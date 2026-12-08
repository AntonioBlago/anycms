import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

export function calculateReadingTime(content: string): number {
  const wordsPerMinute = 200;
  const words = content.split(/\s+/).length;
  const minutes = Math.ceil(words / wordsPerMinute);
  return minutes;
}

const UMLAUTE: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

// The pre-transliteration slug: umlauts were simply dropped ("rckbildung").
function slugifyOhneUmlaute(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}

function umlauteErsetzen(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/[äöüß]/g, (z) => UMLAUTE[z]);
}

/**
 * ANYCMS PATCH: the one URL spelling for posts, categories, tags and authors.
 * German umlauts are transliterated first (ä->ae, ö->oe, ü->ue, ß->ss), so
 * "Rückbildung" becomes "rueckbildung" instead of "rckbildung". Every other
 * run of characters outside a-z and 0-9 (spaces, punctuation, "/", "&")
 * becomes one hyphen, and there is no hyphen at either end:
 * "Rückbildung & Beckenboden / Tipps?" -> "rueckbildung-beckenboden-tipps".
 * A name without any such character ("???") gives "", which never becomes a
 * URL (lib/posts.ts and lib/data.ts drop it). NFC first, so a decomposed "u"
 * plus diaeresis counts as ü.
 */
export function slugify(text: string): string {
  return umlauteErsetzen(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Normalize tag names for URLs (alias for slugify)
 */
export const normalizeTagName = slugify;

/**
 * Spellings that were linked before slugify was used everywhere: the bare
 * lowercase name (category links and the sitemap, spaces as %20), spaces as
 * hyphens with umlauts kept (lib/data.ts, AuthorSidebar) and slugify without
 * transliteration (tag links), plus the transliterated slug of PR #15 that
 * dropped punctuation instead of turning it into a hyphen. The current slug
 * is in the list too, so an upper-case spelling ("Rueckbildung-Tipps") is
 * found. Compared case-insensitively.
 */
function fruehereSlugs(name: string): string[] {
  const klein = name.normalize('NFC').toLowerCase();
  return [
    slugify(name),
    klein,
    klein.replace(/\s+/g, '-'),
    slugifyOhneUmlaute(name.normalize('NFC')),
    slugifyOhneUmlaute(umlauteErsetzen(name)),
  ];
}

/**
 * For a URL segment (Astro.params, already decoded) that is an earlier or an
 * upper-case spelling of one of `names`, returns the slug to redirect to with
 * 301. The target is the canonical slug itself (lower case, no trailing
 * slash), so the redirect is a single hop. Returns null if the segment
 * already is a current slug or matches nothing, so unknown slugs never loop.
 */
export function slugRedirect(names: Iterable<string | undefined>, segment: string | undefined): string | null {
  if (!segment) return null;
  const liste = [...new Set([...names].filter((n): n is string => Boolean(n) && slugify(n) !== ''))];
  if (liste.some((name) => slugify(name) === segment)) return null;
  const gesucht = segment.normalize('NFC').toLowerCase();
  const treffer = liste.find((name) => fruehereSlugs(name).includes(gesucht));
  return treffer ? slugify(treffer) : null;
}

export function sortPostsByDate<T extends { data: { publishDate: Date } }>(
  posts: T[]
): T[] {
  return posts.sort(
    (a, b) => b.data.publishDate.getTime() - a.data.publishDate.getTime()
  );
}

export interface Heading {
  depth: number;
  text: string;
  slug: string;
}

export function extractHeadings(markdown: string): Heading[] {
  const headingRegex = /^(#{2,3})\s+(.+)$/gm;
  const headings: Heading[] = [];
  let match;

  while ((match = headingRegex.exec(markdown)) !== null) {
    const depth = match[1].length;
    const text = match[2].trim();
    const slug = slugify(text);

    headings.push({ depth, text, slug });
  }

  return headings;
}

export interface FAQItem {
  question: string;
  answer: string;
}

export function extractFAQ(markdown: string): FAQItem[] {
  const faqItems: FAQItem[] = [];

  // Find FAQ section - look for headings like "FAQ", "Frequently Asked Questions", etc.
  const faqSectionRegex = /^##\s+(FAQ|Frequently Asked Questions|Common Questions)[\s\S]*$/im;
  const faqMatch = markdown.match(faqSectionRegex);

  if (!faqMatch) {
    return faqItems;
  }

  // Get the content after the FAQ heading
  const faqSectionStart = faqMatch.index!;
  const afterFAQ = markdown.substring(faqSectionStart);

  // Find the end of FAQ section (next ## heading or end of document)
  const nextSectionMatch = afterFAQ.substring(1).match(/^##\s+/m);
  const faqContent = nextSectionMatch
    ? afterFAQ.substring(0, nextSectionMatch.index! + 1)
    : afterFAQ;

  // Extract Q&A pairs
  // Pattern: **Question?** followed by answer paragraph(s)
  const qaRegex = /\*\*([^*]+\?)\*\*\s*\n\n([^\n*]+(?:\n(?!\*\*)[^\n*]+)*)/g;
  let match;

  while ((match = qaRegex.exec(faqContent)) !== null) {
    const question = match[1].trim();
    const answer = match[2].trim();

    if (question && answer) {
      faqItems.push({ question, answer });
    }
  }

  return faqItems;
}

export interface ReviewItem {
  itemName: string;
  ratingValue: number;
  bestRating: number;
  worstRating: number;
  reviewBody?: string;
}

/**
 * Parse table cells from a markdown table row
 */
function parseTableCells(row: string): string[] {
  return row.split('|').map(cell => cell.trim()).filter(Boolean);
}

/**
 * Find the table header row before a given position in markdown
 */
function findTableHeader(markdown: string, beforeIndex: number): string | null {
  const lines = markdown.substring(0, beforeIndex).split('\n');

  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 10); i--) {
    const line = lines[i];
    if (line.includes('|') && !line.includes('---') && !line.includes('Overall Quality Score')) {
      return line;
    }
  }
  return null;
}

/**
 * Extract review items from markdown comparison tables
 * Looks for tables with "Overall Quality Score" rows containing X/10 ratings
 */
export function extractReviews(markdown: string): ReviewItem[] {
  const scoreMatch = markdown.match(/\|\s*Overall Quality Score\s*\|(.*?)\|/i);
  if (!scoreMatch) return [];

  const headerRow = findTableHeader(markdown, scoreMatch.index!);
  if (!headerRow) return [];

  const productNames = parseTableCells(headerRow).slice(1); // Skip metric column
  const ratings = parseTableCells(scoreMatch[1]);
  const ratingPattern = /([\d.]+)\/(\d+)/;

  return ratings.reduce<ReviewItem[]>((items, ratingText, index) => {
    const productName = productNames[index];
    const match = ratingText.match(ratingPattern);

    if (match && productName) {
      items.push({
        itemName: productName,
        ratingValue: parseFloat(match[1]),
        bestRating: parseInt(match[2]),
        worstRating: 1,
        reviewBody: extractProductMention(markdown, productName)
      });
    }
    return items;
  }, []);
}

/**
 * Extract a product mention as review body text
 */
function extractProductMention(markdown: string, productName: string): string {
  const pattern = new RegExp(`\\*\\*${productName}[^*]*\\*\\*[^.]*\\.`, 'i');
  const match = markdown.match(pattern);
  return match ? match[0].replace(/\*\*/g, '').trim() : '';
}
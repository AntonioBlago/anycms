/**
 * Clean pulled article HTML before the page outputs it (card 1645).
 *
 * The blog pages run the `.mdx` body through `marked` at request time and
 * write it with `set:html`. Raw HTML in that body (from `content_format: html`,
 * the admin editor or an old file) would pass `marked` unchanged. The CSP stays
 * the second line; this is the first. Cleaning runs before
 * `splitContentForCTAs`, so every part is already clean.
 *
 * The allowlist is the same as Visibly's push path and lives only in
 * `sanitize-allowlist.json`, a byte-identical copy of the reference
 * `.github/sanitize-allowlist.json` (CI compares them). No list in this file.
 *
 * Server only: imported by the server-rendered blog pages.
 */
import sanitizeHtml from 'sanitize-html';

import allowlist from './sanitize-allowlist.json';

/**
 * sanitize-html has no `filter_style_properties` like nh3. Each allowed
 * property accepts any value except one that loads or evaluates something:
 * stricter than the Python filter, never looser.
 */
const STIL_WERT = /^(?![\s\S]*(?:url|expression)\s*\()[\s\S]*$/i;

const allowedStyles: Record<string, Record<string, RegExp[]>> = {
  '*': Object.fromEntries(allowlist.style_properties.map((p) => [p, [STIL_WERT]])),
};

/**
 * `marked` has no footnotes: `[^1]: [x](javascript:…)` becomes a link whose
 * href is the relative string `%5Bx%5D(javascript:…)`. No browser runs that,
 * but it is not a target anyone wants either, so it goes.
 */
const SKRIPT_ZIEL = /(?:java|vb)script\s*:/i;

function ohneSkriptZiel(attr: string): sanitizeHtml.Transformer {
  return (tagName, attribs) => {
    const wert = attribs[attr];
    if (wert !== undefined) {
      let dekodiert = wert;
      try {
        dekodiert = decodeURIComponent(wert);
      } catch {
        /* kaputte Kodierung: roh pruefen */
      }
      if (SKRIPT_ZIEL.test(dekodiert.replace(/[\s\u0000-\u001f]+/g, ''))) {
        const { [attr]: _weg, ...rest } = attribs;
        return { tagName, attribs: rest };
      }
    }
    return { tagName, attribs };
  };
}

const OPTIONEN: sanitizeHtml.IOptions = {
  allowedTags: allowlist.tags,
  allowedAttributes: allowlist.attributes,
  allowedSchemes: allowlist.url_schemes,
  allowedSchemesByTag: {},
  allowedStyles,
  // Inhalt dieser Tags faellt ganz weg, statt als Text stehen zu bleiben.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript'],
  transformTags: { a: ohneSkriptZiel('href'), img: ohneSkriptZiel('src') },
};

export function sanitize(html: string | null | undefined): string {
  if (!html) return '';
  return sanitizeHtml(html, OPTIONEN);
}

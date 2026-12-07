/**
 * Visibly webhook for this template.
 *
 * Paste this URL into Visibly as a CMS connection of type "webhook":
 *   https://your-domain.com/api/visibly/webhook
 *
 * The whole connector is this file plus `src/lib/visibly-storage.ts`. Drop
 * both into any Astro project with `output: 'server'` and swap `storeArticle`
 * for however that project stores posts.
 */

import type { APIRoute } from 'astro';
import { handleWebhook } from '@anycms/ai-automation-connector';

import { storeArticle } from '../../../lib/visibly-storage';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  // Read the RAW body, not parsed JSON: the signature covers the bytes that
  // were sent. Re-serializing changes key order and whitespace, and every
  // valid signature would fail.
  const raw = await request.text();

  const { status, body } = await handleWebhook(
    raw,
    request.headers.get('x-webhook-signature'),
    {
      secret: process.env.VISIBLY_WEBHOOK_SECRET ?? '',
      apiKey: process.env.VISIBLY_API_KEY ?? '',
      baseUrl: process.env.VISIBLY_BASE_URL,
      onArticle: async (article) => {
        // Approving in Visibly is the approval, so articles go live directly.
        // VISIBLY_PUBLISH_DIRECTLY=false stores them as drafts instead.
        const draft = process.env.VISIBLY_PUBLISH_DIRECTLY?.trim().toLowerCase() === 'false';
        const stored = await storeArticle(article, {
          siteUrl: process.env.SITE_URL ?? 'http://localhost:4321',
          draft,
          author: process.env.VISIBLY_AUTHOR ?? 'admin',
        });
        // The returned URL goes back to Visibly, which then marks the article
        // published and targets this post for later updates. A draft has no
        // public page (its URL answers 404), so nothing is confirmed for it.
        return draft ? null : (stored?.url ?? null);
      },
    },
  );

  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
};

// Every other method (GET in the browser, too) answers 405 like Next.js and
// Flask. Without this export Astro answers 404, which reads as "not deployed".
export const ALL: APIRoute = () =>
  new Response(null, { status: 405, headers: { Allow: 'POST' } });

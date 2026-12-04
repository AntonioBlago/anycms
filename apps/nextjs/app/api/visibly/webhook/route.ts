/**
 * Visibly-Webhook für Next.js (App Router).
 *
 * In Visibly als CMS-Verbindung vom Typ "webhook" eintragen:
 *   https://deine-domain.de/api/visibly/webhook
 */
import { after } from 'next/server';
import { handleWebhook } from '@anycms/ai-automation-connector';
import { speichereArtikel } from '@anycms/ai-automation-connector/storage';

// Node-Runtime ist Pflicht: der Connector schreibt Dateien bzw. nutzt Buffer, das kann Edge nicht.
export const runtime = 'nodejs';
// Nichts an dieser Route ist cachebar.
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  // Den ROHEN Körper lesen: die Signatur gilt für die gesendeten Bytes. Ein
  // Re-Serialisieren aus geparstem JSON ändert sie und lässt jede gültige
  // Signatur durchfallen.
  const roh = await request.text();

  const { status, body } = await handleWebhook(
    roh,
    request.headers.get('x-webhook-signature'),
    {
      secret: process.env.VISIBLY_WEBHOOK_SECRET ?? '',
      apiKey: process.env.VISIBLY_API_KEY ?? '',
      baseUrl: process.env.VISIBLY_BASE_URL,
      onArticle: async (artikel) => {
        const gespeichert = await speichereArtikel(artikel, {
          siteUrl: process.env.SITE_URL ?? 'http://localhost:3000',
        });
        return gespeichert?.url ?? null;
      },
      // Vercel: Funktion lebt, bis Abruf, Commit und Bestätigung fertig sind.
      waitUntil: after,
    },
  );

  return Response.json(body, { status });
}

/**
 * GitHub backend: every delivered article becomes a commit in the blog repository.
 *
 * For hosts without a persistent disk, such as Vercel. The webhook commits the
 * Markdown file through the GitHub Contents API, the host rebuilds on push, and
 * the new deployment reads the file from its own checkout. Reads therefore go
 * to the local directory exactly like the file backend.
 *
 * Token: fine-grained, only the blog repository, Contents "Read and write".
 * Nothing else is called, so nothing else is needed.
 */

import path from 'node:path';

import type { VisiblyArticle } from './index.js';
import { alsDatei, FileStore } from './store-files.js';
import type { ArtikelEintrag, ArtikelKopf, GespeicherterArtikel, Store } from './store.js';

export interface GithubOptionen {
  token: string;
  /** `owner/repository` */
  repo: string;
  branch?: string;
  /** Folder inside the repository, e.g. `content` or `apps/nextjs/content` in a monorepo. */
  repoPfad?: string;
  /** Where this deployment finds the same folder on disk. */
  lokalerPfad?: string;
}

const API = 'https://api.github.com';

export class GithubStore implements Store {
  readonly art = 'github' as const;
  private readonly leser: FileStore;
  private readonly branch: string;
  private readonly repoPfad: string;

  constructor(private readonly opts: GithubOptionen) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) {
      throw new Error(`GITHUB_REPOSITORY muss owner/repository sein, ist ${JSON.stringify(opts.repo)}`);
    }
    this.branch = opts.branch || 'main';
    this.repoPfad = (opts.repoPfad ?? 'content').replace(/^\/+|\/+$/g, '');
    this.leser = new FileStore(opts.lokalerPfad ?? path.resolve('content'));
  }

  async init(): Promise<void> {}

  async speichern(artikel: VisiblyArticle, siteUrl: string): Promise<GespeicherterArtikel | null> {
    const datei = alsDatei(artikel, siteUrl);
    if (!datei) return null;

    const pfad = [this.repoPfad, ...datei.teile, `${datei.slug}.md`].filter(Boolean).join('/');
    const vorhanden = await this.lies(pfad);
    // Gleicher Inhalt, kein Commit: jeder Commit löst einen Build aus, und eine
    // wiederholte Zustellung soll nichts kosten.
    if (vorhanden?.inhalt !== datei.inhalt) {
      // ponytail: kein Wiederholen bei 409 (sha veraltet); beanspruchen() verhindert
      // parallele Zustellungen je Artikel, die nächste Zustellung holt den Stand nach.
      await this.schreib(
        pfad,
        datei.inhalt,
        vorhanden?.sha,
        `blog: ${datei.slug} (Visibly #${artikel.id}, Rev. ${artikel.revision ?? 1})`,
      );
    }
    return { slug: datei.slug, url: datei.url };
  }

  liste(): Promise<ArtikelKopf[]> {
    return this.leser.liste();
  }

  lesen(urlPfad: string): Promise<ArtikelEintrag | null> {
    return this.leser.lesen(urlPfad);
  }

  private url(pfad: string): string {
    const kodiert = pfad.split('/').map(encodeURIComponent).join('/');
    return `${API}/repos/${this.opts.repo}/contents/${kodiert}`;
  }

  private async anfrage(url: string, init: RequestInit = {}): Promise<Response> {
    return fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.opts.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'anycms-ai-automation-connector',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
  }

  /** Datei und sha lesen; `null`, wenn es sie noch nicht gibt. */
  private async lies(pfad: string): Promise<{ sha: string; inhalt: string } | null> {
    const antwort = await this.anfrage(`${this.url(pfad)}?ref=${encodeURIComponent(this.branch)}`);
    // 404 heißt auch "Token sieht das Repository nicht"; das meldet dann der PUT.
    if (antwort.status === 404) return null;
    if (!antwort.ok) throw this.fehler('lesen', pfad, antwort.status);
    const daten = (await antwort.json()) as { sha: string; content?: string };
    return { sha: daten.sha, inhalt: Buffer.from(daten.content ?? '', 'base64').toString('utf8') };
  }

  private async schreib(pfad: string, inhalt: string, sha: string | undefined, message: string) {
    const antwort = await this.anfrage(this.url(pfad), {
      method: 'PUT',
      body: JSON.stringify({
        message,
        content: Buffer.from(inhalt, 'utf8').toString('base64'),
        branch: this.branch,
        ...(sha ? { sha } : {}),
      }),
    });
    if (!antwort.ok) throw this.fehler('schreiben', pfad, antwort.status);
  }

  /** Fehler mit dem wahrscheinlichen Grund; der Token erscheint nie in der Meldung. */
  private fehler(aktion: string, pfad: string, status: number): Error {
    const grund =
      status === 401
        ? 'Token ungültig oder abgelaufen'
        : status === 403 || status === 404
          ? `Token braucht Zugriff auf ${this.opts.repo} mit Contents "Read and write" (bei Organisationen ggf. Freigabe durch einen Owner)`
          : status === 409 || status === 422
            ? `Branch ${this.branch} geschützt (Pull Requests verlangt) oder Datei zwischenzeitlich geändert`
            : 'unerwartete Antwort';
    return new Error(`[visibly] GitHub ${aktion} ${pfad}: ${status}, ${grund}`);
  }
}

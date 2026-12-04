/**
 * GitHub backend: every delivered article becomes a commit in the blog repository.
 *
 * For hosts without a persistent disk (Vercel) or when the articles should live
 * in Git (Railway deploying from the repository). The webhook commits the file
 * through the GitHub Contents API, the host redeploys on push, and the new
 * deployment reads the file from its own checkout. Reads therefore go to the
 * local directory exactly like the file backend.
 *
 * Token: fine-grained, only the blog repository, Contents "Read and write".
 * Nothing else is called, so nothing else is needed.
 *
 * `GithubRepo` is usable on its own: starters with their own file format (Astro
 * writes MDX) commit through `githubAusUmgebung()` without the Store interface.
 */

import path from 'node:path';

import type { VisiblyArticle } from './index.js';
import { alsDatei, FileStore } from './store-files.js';
import type { ArtikelEintrag, ArtikelKopf, GespeicherterArtikel, Store } from './store.js';

/** GitHub Enterprise and tests point this elsewhere; GitHub Actions sets the public default itself. */
const api = () => (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/+$/, '');

/** Read and write single files of one repository branch. */
export class GithubRepo {
  readonly branch: string;

  constructor(
    private readonly token: string,
    readonly repo: string,
    branch?: string,
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new Error(`GITHUB_REPOSITORY muss owner/repository sein, ist ${JSON.stringify(repo)}`);
    }
    this.branch = branch || 'main';
  }

  /**
   * Commit `inhalt` nach `pfad`, wenn er sich vom Stand im Repository unterscheidet.
   * Gleicher Inhalt, kein Commit: jeder Commit löst einen Deploy aus, und eine
   * wiederholte Zustellung soll nichts kosten. Liefert, ob committet wurde.
   */
  async schreibeWennGeaendert(pfad: string, inhalt: string, message: string): Promise<boolean> {
    const vorhanden = await this.lies(pfad);
    if (vorhanden?.inhalt === inhalt) return false;
    // ponytail: kein Wiederholen bei 409 (sha veraltet); beanspruchen() verhindert
    // parallele Zustellungen je Artikel, die nächste Zustellung holt den Stand nach.
    await this.schreib(pfad, inhalt, vorhanden?.sha, message);
    return true;
  }

  private url(pfad: string): string {
    const kodiert = pfad.split('/').map(encodeURIComponent).join('/');
    return `${api()}/repos/${this.repo}/contents/${kodiert}`;
  }

  private async anfrage(url: string, init: RequestInit = {}): Promise<Response> {
    return fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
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
          ? `Token braucht Zugriff auf ${this.repo} mit Contents "Read and write" (bei Organisationen ggf. Freigabe durch einen Owner)`
          : status === 409 || status === 422
            ? `Branch ${this.branch} geschützt (Pull Requests verlangt) oder Datei zwischenzeitlich geändert`
            : 'unerwartete Antwort';
    return new Error(`[visibly] GitHub ${aktion} ${pfad}: ${status}, ${grund}`);
  }
}

/**
 * Das Repository aus der Umgebung, nur bei `ARTICLE_STORE=github`; sonst `null`.
 *
 * Nur ausdrücklich: GITHUB_REPOSITORY setzt auch GitHub Actions, und ein Build
 * dort soll nicht plötzlich ins Repository schreiben. `standardPfad` ist der
 * Ordner im Repository, wenn `GITHUB_CONTENT_PATH` fehlt.
 */
export function githubAusUmgebung(standardPfad: string): { repo: GithubRepo; pfad: string } | null {
  if ((process.env.ARTICLE_STORE ?? '').toLowerCase() !== 'github') return null;
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
  if (!token || !repo) {
    throw new Error('ARTICLE_STORE=github, aber GITHUB_TOKEN oder GITHUB_REPOSITORY fehlt');
  }
  return {
    repo: new GithubRepo(token, repo, process.env.GITHUB_BRANCH),
    pfad: (process.env.GITHUB_CONTENT_PATH ?? standardPfad).replace(/^\/+|\/+$/g, ''),
  };
}

export class GithubStore implements Store {
  readonly art = 'github' as const;
  private readonly leser: FileStore;

  /**
   * @param repoPfad Ordner im Repository, z. B. `content` oder `apps/nextjs/content`.
   * @param lokalerPfad Wo dieses Deployment denselben Ordner liest.
   */
  constructor(
    private readonly repo: GithubRepo,
    private readonly repoPfad = 'content',
    lokalerPfad: string = path.resolve('content'),
  ) {
    this.leser = new FileStore(lokalerPfad);
  }

  async init(): Promise<void> {}

  async speichern(artikel: VisiblyArticle, siteUrl: string): Promise<GespeicherterArtikel | null> {
    const datei = alsDatei(artikel, siteUrl);
    if (!datei) return null;
    const pfad = [this.repoPfad, ...datei.teile, `${datei.slug}.md`].filter(Boolean).join('/');
    await this.repo.schreibeWennGeaendert(
      pfad,
      datei.inhalt,
      `blog: ${datei.slug} (Visibly #${artikel.id}, Rev. ${artikel.revision ?? 1})`,
    );
    return { slug: datei.slug, url: datei.url };
  }

  liste(): Promise<ArtikelKopf[]> {
    return this.leser.liste();
  }

  lesen(urlPfad: string): Promise<ArtikelEintrag | null> {
    return this.leser.lesen(urlPfad);
  }
}

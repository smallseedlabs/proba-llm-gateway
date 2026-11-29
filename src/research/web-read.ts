import type { LimbResult } from '../ports/limbs.js';
import { assertResolvedPublic, parsePublicHttpUrl, UnsafeUrlError } from './ssrf.js';

export const WEB_READ_MAX_BYTES = 1_500_000;
export const WEB_READ_TEXT_CAP = 40_000;
const HEAD_CHARS = 1_000;
const WINDOW = 450;
const MAX_WINDOWS = 4;
const MAX_REDIRECTS = 3;

export interface WebReadOptions {
  fetchImpl?: typeof fetch;
  resolveAddresses?: (url: URL) => Promise<string[]>;
  timeoutMs?: number;
  now?: () => Date;
}

/** A page the brain actually read this run. `text` is what a cited quote must appear in. */
export interface ReadPage {
  url: string;
  retrievedAt: string;
  title: string;
  text: string;
}

/** Decoded in a single pass so '&amp;lt;' stays '&lt;' (no double-unescaping). */
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#34': '"', apos: "'", '#39': "'", pound: '£' };

export function htmlToText(html: string): { title: string; text: string } {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const text = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|pound|#34|#39);/gi, (_m, name: string) => ENTITIES[name.toLowerCase()] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, text };
}

export function normalizeForQuote(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Read-only GET of a public https page (SSRF-guarded, redirects re-checked, size-capped). Returns excerpts, never invents. */
export async function executeWebRead(
  rawUrl: string,
  find: string | undefined,
  options: WebReadOptions = {}
): Promise<{ result: LimbResult; page?: ReadPage }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolve = options.resolveAddresses ?? assertResolvedPublic;
  const now = options.now ?? (() => new Date());
  let url: URL;
  try {
    url = parsePublicHttpUrl(rawUrl);
    if (url.protocol !== 'https:') throw new UnsafeUrlError('web.read only reads https pages');
  } catch (err) {
    return { result: { ok: false, code: 'unsafe_url', message: err instanceof Error ? err.message : 'unsafe url' } };
  }
  try {
    let res: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await resolve(url);
      res = await fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; ProbaResearchBot/1.0)', accept: 'text/html,text/plain,application/xhtml+xml' },
        signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        url = parsePublicHttpUrl(new URL(res.headers.get('location')!, url).toString());
        if (url.protocol !== 'https:') throw new UnsafeUrlError('redirected to a non-https page');
        continue;
      }
      break;
    }
    if (!res || (res.status >= 300 && res.status < 400)) return { result: { ok: false, code: 'too_many_redirects', message: 'page redirected too many times' } };
    if (!res.ok) return { result: { ok: false, code: 'fetch_failed', message: `page returned HTTP ${res.status}` } };
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/|html|xml/i.test(type)) return { result: { ok: false, code: 'unsupported_content', message: `page content-type ${type || 'unknown'} is not readable text` } };
    const buf = new Uint8Array(await res.arrayBuffer());
    const body = new TextDecoder().decode(buf.length > WEB_READ_MAX_BYTES ? buf.slice(0, WEB_READ_MAX_BYTES) : buf);
    const { title, text: full } = /html|xml/i.test(type) ? htmlToText(body) : { title: '', text: body.replace(/\s+/g, ' ').trim() };
    const text = full.slice(0, WEB_READ_TEXT_CAP);
    const retrievedAt = now().toISOString();
    const page: ReadPage = { url: url.toString(), retrievedAt, title, text };
    const excerpts: string[] = [];
    const needle = (find ?? '').trim().toLowerCase();
    if (needle) {
      const lower = text.toLowerCase();
      let from = 0;
      while (excerpts.length < MAX_WINDOWS) {
        const i = lower.indexOf(needle, from);
        if (i < 0) break;
        excerpts.push(text.slice(Math.max(0, i - WINDOW), i + needle.length + WINDOW));
        from = i + WINDOW;
      }
    }
    return {
      result: {
        ok: true,
        data: {
          url: page.url,
          title,
          retrievedAt,
          head: text.slice(0, excerpts.length > 0 ? 500 : HEAD_CHARS),
          ...(needle ? { find: needle, matches: excerpts.length, excerpts } : {}),
          note: 'Quote text verbatim from head/excerpts when citing; a quote that is not on this page is refused.',
        },
      },
      page,
    };
  } catch (err) {
    if (err instanceof UnsafeUrlError) return { result: { ok: false, code: 'unsafe_url', message: err.message } };
    return { result: { ok: false, code: 'fetch_failed', message: err instanceof Error ? err.message : 'page could not be read' } };
  }
}

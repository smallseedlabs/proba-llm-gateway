import type { LimbResult } from '../ports/limbs.js';
import { assertResolvedPublic, parsePublicHttpUrl, UnsafeUrlError } from './ssrf.js';

/** A dated exchange rate the run actually fetched. Plan minimums in another currency may only use this. */
export interface FxRate {
  from: string;
  to: string;
  rate: number;
  asOf: string;
  source: string;
}

export interface FxRateOptions {
  fetchImpl?: typeof fetch;
  resolveAddresses?: (url: URL) => Promise<string[]>;
  now?: () => Date;
  /** Base URL of the public rates feed (default: the open.er-api.com v6 feed, keyless, dated, updated daily). */
  baseUrl?: string;
}

const DEFAULT_BASE = 'https://open.er-api.com/v6/latest';
const SOURCE = 'open.er-api.com (ExchangeRate-API open feed, reference rate, not a bank or Meta rate)';

/** Read-only GET of a public dated exchange rate. Never invents a rate: any failure is an error result. */
export async function executeFxRate(
  fromRaw: string,
  toRaw: string,
  options: FxRateOptions = {}
): Promise<{ result: LimbResult; fx?: FxRate }> {
  const from = fromRaw.trim().toUpperCase();
  const to = toRaw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return { result: { ok: false, code: 'bad_request', message: 'from and to must be 3-letter currency codes' } };
  if (from === to) {
    const fx = { from, to, rate: 1, asOf: (options.now?.() ?? new Date()).toISOString(), source: 'same currency' };
    return { result: { ok: true, data: fx }, fx };
  }
  try {
    const url = parsePublicHttpUrl(`${options.baseUrl ?? DEFAULT_BASE}/${from}`);
    await (options.resolveAddresses ?? assertResolvedPublic)(url);
    const res = await (options.fetchImpl ?? fetch)(url.toString(), { redirect: 'error', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { result: { ok: false, code: 'fx_unavailable', message: `rate feed answered HTTP ${res.status}` } };
    const body = (await res.json()) as { result?: string; time_last_update_utc?: string; rates?: Record<string, number> };
    const rate = body.rates?.[to];
    if (body.result !== 'success' || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      return { result: { ok: false, code: 'fx_unavailable', message: `no ${from}->${to} rate in the feed` } };
    }
    const parsed = body.time_last_update_utc ? new Date(body.time_last_update_utc) : (options.now?.() ?? new Date());
    const fx: FxRate = { from, to, rate, asOf: (Number.isNaN(parsed.getTime()) ? (options.now?.() ?? new Date()) : parsed).toISOString(), source: SOURCE };
    return { result: { ok: true, data: fx }, fx };
  } catch (e) {
    if (e instanceof UnsafeUrlError) return { result: { ok: false, code: 'blocked', message: e.message } };
    return { result: { ok: false, code: 'fx_unavailable', message: 'the rate feed could not be reached' } };
  }
}

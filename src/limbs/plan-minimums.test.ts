import { describe, expect, it } from 'vitest';
import { checkPlan, DEFAULT_PLAN_RULES, type MinimumsContext } from './plan-sections.js';
import { executeWebRead } from '../research/web-read.js';

const ctx = (over: Partial<MinimumsContext> = {}): MinimumsContext => ({
  platformAnswers: { meta: { ok: true, currency: 'GBP', asOf: '2026-11-28T23:00:00Z', endpoint: 'GET /act_1/minimum_budgets', fields: { min_daily_budget_imp: 0.75, min_daily_budget_low_freq: 3.72 } } },
  readPages: {},
  searched: false,
  ...over,
});
const rules = (c: MinimumsContext) => ({ ...DEFAULT_PLAN_RULES, spendCaps: { lifetimeCap: 10, dailyCap: 1.42 }, minimumsContext: c });
const plan = (daily: number, minimums: unknown[]) => ({
  platform: 'meta', successMetric: 'clicks', durationDays: 7, dailyBudget: daily, cells: [{ platform: 'meta', dailyBudget: daily }], confidence: 'low', minimums,
});

describe('platform minimums: known before allocating, never below, never invented', () => {
  it('a plan without a minimum for each platform is refused', () => {
    expect(checkPlan(plan(1.42, []), rules(ctx()))).toMatchObject({ ok: false, reason: expect.stringContaining('plan.minimums is required for meta') });
  });

  it('a cell below the platform-reported minimum is refused; at or above is accepted and cited as evidence', () => {
    const entry = { platform: 'meta', source: 'platform_api', field: 'min_daily_budget_low_freq', minDailyBudget: 3.72 };
    expect(checkPlan(plan(1.42, [entry]), rules(ctx()))).toMatchObject({ ok: false, reason: expect.stringContaining('below that platform') });
    const fewerDays = { ...plan(3.72, [entry]), durationDays: 2 };
    const ok = checkPlan(fewerDays, { ...rules(ctx()), spendCaps: { lifetimeCap: 10, dailyCap: 5 } });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.plan?.evidence?.some((e) => e.ref === 'ads.platform_minimums:meta')).toBe(true);
  });

  it('a platform_api number that the platform did not return is refused', () => {
    expect(checkPlan(plan(1.42, [{ platform: 'meta', source: 'platform_api', minDailyBudget: 0.5 }]), rules(ctx()))).toMatchObject({ ok: false, reason: expect.stringContaining('not one of the values') });
    expect(checkPlan(plan(1.42, [{ platform: 'meta', source: 'platform_api', minDailyBudget: 0.75 }]), rules({ platformAnswers: {}, readPages: {}, searched: false }))).toMatchObject({ ok: false });
  });

  it('research: the page must have been read and the quote must be verbatim and contain the number', () => {
    const pages = { 'https://example.com/help': { retrievedAt: '2026-11-28T23:10:00Z', text: 'Your daily budget must be at least £1 per ad group.' } };
    const base = { platform: 'reddit', source: 'research', url: 'https://example.com/help', quote: 'daily budget must be at least £1 per ad group', sourceAmount: 1, sourceCurrency: 'GBP', minDailyBudget: 1 };
    const p = (m: unknown) => ({ platform: 'reddit', successMetric: 'clicks', durationDays: 7, dailyBudget: 1.42, cells: [{ platform: 'reddit', dailyBudget: 1.42 }], confidence: 'low', minimums: [m] });
    const c = rules(ctx({ platformAnswers: { reddit: { ok: false } }, readPages: pages, searched: true, currency: 'GBP' }));
    expect(checkPlan(p(base), c).ok).toBe(true);
    expect(checkPlan(p({ ...base, quote: 'there is no minimum at all anywhere' }), c).ok).toBe(false);
    expect(checkPlan(p({ ...base, url: 'https://example.com/other' }), c).ok).toBe(false);
    expect(checkPlan(p({ ...base, sourceAmount: 7, minDailyBudget: 7 }), c).ok).toBe(false);
  });

  it('"unavailable" needs the platform API asked, a search done, and not high confidence', () => {
    const p = { platform: 'reddit', successMetric: 'clicks', durationDays: 7, dailyBudget: 1.42, cells: [{ platform: 'reddit', dailyBudget: 1.42 }], minimums: [{ platform: 'reddit', source: 'unavailable', note: 'API exposes none; docs searched, no figure' }] };
    expect(checkPlan({ ...p, confidence: 'low' }, rules(ctx({ platformAnswers: {}, searched: true }))).ok).toBe(false);
    expect(checkPlan({ ...p, confidence: 'low' }, rules(ctx({ platformAnswers: { reddit: { ok: false } }, searched: false }))).ok).toBe(false);
    expect(checkPlan({ ...p, confidence: 'high' }, rules(ctx({ platformAnswers: { reddit: { ok: false } }, searched: true }))).ok).toBe(false);
    expect(checkPlan({ ...p, confidence: 'low' }, rules(ctx({ platformAnswers: { reddit: { ok: false } }, searched: true }))).ok).toBe(true);
  });

  it('goal caps still bind with minimums known', () => {
    const entry = { platform: 'meta', source: 'platform_api', minDailyBudget: 0.75 };
    const r = checkPlan(plan(5, [entry]), rules(ctx()));
    expect(r.ok).toBe(false);
  });
});

describe('web.read', () => {
  const html = '<html><title>Budgets</title><body><p>The minimum daily budget is £5.00 for each ad.</p><script>x=1</script></body></html>';
  const fetchOk = (async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
  const resolve = async () => ['93.184.216.34'];

  it('returns a dated page with excerpts around the term and keeps its text for quote checking', async () => {
    const { result, page } = await executeWebRead('https://example.com/b', 'minimum', { fetchImpl: fetchOk, resolveAddresses: resolve, now: () => new Date('2026-11-28T23:00:00Z') });
    expect(result.ok).toBe(true);
    expect(page?.retrievedAt).toBe('2026-11-28T23:00:00.000Z');
    expect(page?.text).toContain('minimum daily budget is £5.00');
    expect(page?.text).not.toContain('x=1');
    if (result.ok) expect((result.data as { matches: number }).matches).toBe(1);
  });

  it('refuses non-https and private addresses', async () => {
    expect((await executeWebRead('http://example.com/', undefined, { fetchImpl: fetchOk, resolveAddresses: resolve })).result.ok).toBe(false);
    expect((await executeWebRead('https://127.0.0.1/', undefined, { fetchImpl: fetchOk })).result.ok).toBe(false);
  });
});

describe('web.read text decoding', () => {
  it('decodes entities once (an escaped entity stays escaped)', async () => {
    const { htmlToText } = await import('../research/web-read.js');
    expect(htmlToText('<p>A &amp;lt; B &pound;5 &amp; C</p>').text).toBe('A &lt; B £5 & C');
  });
});

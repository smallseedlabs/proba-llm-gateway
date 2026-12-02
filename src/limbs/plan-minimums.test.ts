import { describe, expect, it } from 'vitest';
import { checkMinimums, checkPlan, DEFAULT_PLAN_RULES, type MinimumsContext } from './plan-sections.js';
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

  it('strictly binds Meta minimum field to successMetric (clicks/ctr/cpc -> high_freq, impressions/reach -> imp)', () => {
    const metaHighFreqCtx = ctx({
      platformAnswers: {
        meta: {
          ok: true,
          currency: 'GBP',
          asOf: '2026-11-28T23:00:00Z',
          endpoint: 'GET /act_1/minimum_budgets',
          fields: { min_daily_budget_imp: 0.75, min_daily_budget_high_freq: 3.72 },
        },
      },
    });
    const cells = [{ platform: 'meta' as const, dailyBudget: 5 }];
    for (const metric of ['clicks', 'ctr', 'cpc'] as const) {
      expect(
        checkMinimums(
          [{ platform: 'meta', source: 'platform_api', field: 'min_daily_budget_imp', minDailyBudget: 0.75 }],
          cells,
          'low',
          metaHighFreqCtx,
          metric
        )
      ).toMatchObject({ ok: false, reason: expect.stringContaining('min_daily_budget_high_freq') });
      expect(
        checkMinimums(
          [{ platform: 'meta', source: 'platform_api', minDailyBudget: 0.75 }],
          cells,
          'low',
          metaHighFreqCtx,
          metric
        ).ok
      ).toBe(false);
      expect(
        checkMinimums(
          [{ platform: 'meta', source: 'platform_api', field: 'min_daily_budget_high_freq', minDailyBudget: 3.72 }],
          cells,
          'low',
          metaHighFreqCtx,
          metric
        ).ok
      ).toBe(true);
    }
    for (const metric of ['impressions', 'reach'] as const) {
      expect(
        checkMinimums(
          [{ platform: 'meta', source: 'platform_api', field: 'min_daily_budget_high_freq', minDailyBudget: 3.72 }],
          cells,
          'low',
          metaHighFreqCtx,
          metric
        )
      ).toMatchObject({ ok: false, reason: expect.stringContaining('min_daily_budget_imp') });
      expect(
        checkMinimums(
          [{ platform: 'meta', source: 'platform_api', field: 'min_daily_budget_imp', minDailyBudget: 0.75 }],
          cells,
          'low',
          metaHighFreqCtx,
          metric
        ).ok
      ).toBe(true);
    }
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

describe('currency: a platform minimum in another currency needs a fetched rate', () => {
  const aed = { meta: { ok: true, currency: 'AED', asOf: '2026-11-29T00:00:00Z', endpoint: 'GET /act_1/minimum_budgets', fields: { min_daily_budget_imp: 3.69 } } };
  const fx = { 'AED>GBP': { rate: 0.2, asOf: '2026-11-29T00:00:00.000Z', source: 'test feed' } };
  const entry = (amount: number) => ({ platform: 'meta', source: 'platform_api', field: 'min_daily_budget_imp', minDailyBudget: amount });
  const run = (amount: number, fxRates: object | undefined, daily = 1.42) =>
    checkPlan({ ...plan(daily, [entry(amount)]), durationDays: 7 }, rules(ctx({ platformAnswers: aed, currency: 'GBP', ...(fxRates ? { fxRates: fxRates as never } : {}) })));

  it('refuses without an fx.rate result, and refuses the unconverted number', () => {
    expect(run(0.74, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining('fx.rate') });
    expect(run(3.69, fx)).toMatchObject({ ok: false });
  });
  it('accepts the converted figure and still refuses a cell below it', () => {
    expect(run(0.74, fx, 1.42).ok).toBe(true);
    expect(run(0.74, fx, 0.5)).toMatchObject({ ok: false, reason: expect.stringContaining('below that platform') });
  });
});

describe('fx.rate', () => {
  const resolve = async () => ['93.184.216.34'];
  const feed = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('returns a dated rate and never invents one on failure', async () => {
    const { executeFxRate } = await import('../research/fx-rate.js');
    const ok = await executeFxRate('aed', 'gbp', { fetchImpl: feed({ result: 'success', time_last_update_utc: 'Sun, 29 Nov 2026 00:02:31 +0000', rates: { GBP: 0.2 } }), resolveAddresses: resolve });
    expect(ok.fx).toMatchObject({ from: 'AED', to: 'GBP', rate: 0.2, asOf: '2026-11-29T00:02:31.000Z' });
    expect((await executeFxRate('AED', 'GBP', { fetchImpl: feed({ result: 'success', rates: {} }), resolveAddresses: resolve })).result.ok).toBe(false);
    expect((await executeFxRate('AED', 'GBP', { fetchImpl: feed({}, 500), resolveAddresses: resolve })).result.ok).toBe(false);
    expect((await executeFxRate('AED', 'GBP', { baseUrl: 'http://example.com', fetchImpl: feed({}), resolveAddresses: resolve })).result.ok).toBe(false);
  });
});

describe('provisional_try_on_launch: keep connected platforms with unknown minimums in the plan', () => {
  it('accepts provisional_try_on_launch for any connected platform when API returns not_exposed_by_platform_api and platformKnowledge has no cached floor', () => {
    const multiCtx = ctx({
      currency: 'USD',
      platformAnswers: {
        meta: { ok: true, currency: 'USD', asOf: '2026-11-29T00:00:00Z', endpoint: 'GET /act_1/minimum_budgets', fields: { min_daily_budget_high_freq: 5 } },
        reddit: { ok: false, code: 'not_exposed_by_platform_api' },
      },
    });
    const res = checkMinimums(
      [
        { platform: 'meta', source: 'platform_api', field: 'min_daily_budget_high_freq', minDailyBudget: 5 },
        { platform: 'reddit', source: 'provisional_try_on_launch', note: 'Reddit API does not expose floor; verify on launch' },
      ],
      [
        { platform: 'meta', dailyBudget: 6 },
        { platform: 'reddit', dailyBudget: 4 },
      ],
      'medium',
      multiCtx,
      'clicks'
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.minimums.find((m) => m.platform === 'reddit')).toEqual({
        platform: 'reddit',
        source: 'provisional_try_on_launch',
        note: 'Reddit API does not expose floor; verify on launch',
      });
    }
  });

  it('accepts provisional_try_on_launch for meta when API returns not_exposed_by_platform_api', () => {
    const metaNotExposed = ctx({
      currency: 'USD',
      platformAnswers: {
        meta: { ok: false, code: 'not_exposed_by_platform_api' },
      },
    });
    const res = checkMinimums(
      [{ platform: 'meta', source: 'provisional_try_on_launch', note: 'Meta API does not expose floor; verify on launch' }],
      [{ platform: 'meta', dailyBudget: 5 }],
      'low',
      metaNotExposed
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.minimums[0]).toEqual({
        platform: 'meta',
        source: 'provisional_try_on_launch',
        note: 'Meta API does not expose floor; verify on launch',
      });
    }
  });

  it('accepts provisional_try_on_launch when API returns provider_error', () => {
    const providerError = ctx({
      platformAnswers: {
        reddit: { ok: false, code: 'provider_error' },
      },
    });
    expect(
      checkMinimums(
        [{ platform: 'reddit', source: 'provisional_try_on_launch', note: 'Platform API error; verify minimum on launch' }],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        providerError
      ).ok
    ).toBe(true);
  });

  it('refuses provisional_try_on_launch with wrong API code, cached platformKnowledge, or missing note', () => {
    expect(
      checkMinimums(
        [{ platform: 'reddit', source: 'provisional_try_on_launch', note: 'no code' }],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        ctx({ platformAnswers: { reddit: { ok: false, code: 'ads_unreachable' } } })
      )
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/not_exposed_by_platform_api or provider_error/) });

    expect(
      checkMinimums(
        [{ platform: 'reddit', source: 'provisional_try_on_launch', note: 'already cached' }],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        ctx({
          platformAnswers: { reddit: { ok: false, code: 'not_exposed_by_platform_api' } },
          platformKnowledge: { reddit: { minDailyBudget: 5, currency: 'USD' } },
        })
      )
    ).toMatchObject({ ok: false, reason: expect.stringContaining('platform_knowledge already has a cached floor') });

    const redditNotExposed = ctx({
      platformAnswers: {
        reddit: { ok: false, code: 'not_exposed_by_platform_api' },
      },
    });
    expect(
      checkMinimums(
        [{ platform: 'reddit', source: 'provisional_try_on_launch' }],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        redditNotExposed
      )
    ).toMatchObject({ ok: false, reason: expect.stringContaining('note') });
  });

  it('rejects unavailable for connected platforms that returned not_exposed_by_platform_api', () => {
    const unavailableEntry = { platform: 'reddit', source: 'unavailable', note: 'API exposes none; docs searched, no figure' };
    const redditNotExposed = ctx({
      platformAnswers: { reddit: { ok: false, code: 'not_exposed_by_platform_api' } },
      searched: true,
    });
    expect(
      checkMinimums(
        [unavailableEntry],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        redditNotExposed
      )
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/use source provisional_try_on_launch.*not unavailable/) });
  });

  it('rejects unavailable for connected platforms that returned provider_error', () => {
    const unavailableEntry = { platform: 'meta', source: 'unavailable', note: 'Provider error' };
    const metaProviderError = ctx({
      platformAnswers: { meta: { ok: false, code: 'provider_error' } },
      searched: true,
    });
    expect(
      checkMinimums(
        [unavailableEntry],
        [{ platform: 'meta', dailyBudget: 5 }],
        'low',
        metaProviderError
      )
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/use source provisional_try_on_launch.*not unavailable/) });
  });

  it('accepts unavailable for platforms with other error codes after search', () => {
    const unavailableEntry = { platform: 'reddit', source: 'unavailable', note: 'API unreachable; docs searched, no figure' };
    const redditUnreachable = ctx({
      platformAnswers: { reddit: { ok: false, code: 'ads_unreachable' } },
      searched: true,
    });
    expect(
      checkMinimums(
        [unavailableEntry],
        [{ platform: 'reddit', dailyBudget: 5 }],
        'low',
        redditUnreachable
      ).ok
    ).toBe(true);
  });

  it('provisional cells skip minimum budget checks (minimum is verified at launch)', () => {
    const provisionalCtx = ctx({
      currency: 'USD',
      platformAnswers: {
        reddit: { ok: false, code: 'not_exposed_by_platform_api' },
        meta: { ok: true, currency: 'USD', fields: { min_daily_budget_high_freq: 10 } },
      },
    });
    // Reddit cell with low budget passes because it's provisional (no minDailyBudget to check)
    const res = checkMinimums(
      [
        { platform: 'reddit', source: 'provisional_try_on_launch', note: 'Reddit minimum unknown; verify on launch' },
        { platform: 'meta', source: 'platform_api', field: 'min_daily_budget_high_freq', minDailyBudget: 10 },
      ],
      [
        { platform: 'reddit', dailyBudget: 2 }, // Low budget, would fail if minimum was known
        { platform: 'meta', dailyBudget: 10 },
      ],
      'medium',
      provisionalCtx,
      'clicks'
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const redditMin = res.minimums.find((m) => m.platform === 'reddit');
      expect(redditMin?.source).toBe('provisional_try_on_launch');
      expect(redditMin?.minDailyBudget).toBeUndefined();
    }
  });

  it('complete plan with provisional platform passes all checks and flows through', () => {
    const multiPlatformPlan = {
      platform: 'meta' as const,
      successMetric: 'clicks' as const,
      durationDays: 7,
      dailyBudget: 15,
      cells: [
        { platform: 'meta' as const, dailyBudget: 10 },
        { platform: 'reddit' as const, dailyBudget: 5 },
      ],
      minimums: [
        { platform: 'meta', source: 'platform_api', field: 'min_daily_budget_high_freq', minDailyBudget: 10 },
        { platform: 'reddit', source: 'provisional_try_on_launch', note: 'Reddit API does not expose minimums; will verify at launch' },
      ],
      confidence: 'low' as const,
      reasons: { platforms: 'Multi-platform test' },
    };
    const multiCtx = ctx({
      currency: 'USD',
      platformAnswers: {
        meta: { ok: true, currency: 'USD', asOf: '2026-11-29T00:00:00Z', endpoint: 'GET /act_1/minimum_budgets', fields: { min_daily_budget_high_freq: 10 } },
        reddit: { ok: false, code: 'not_exposed_by_platform_api' },
      },
    });
    const result = checkPlan(multiPlatformPlan, { ...DEFAULT_PLAN_RULES, minimumsContext: multiCtx });
    if (!result.ok) {
      console.error('Plan check failed:', result.reason);
    }
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan?.minimums).toHaveLength(2);
      const redditMin = result.plan?.minimums?.find((m) => m.platform === 'reddit');
      expect(redditMin?.source).toBe('provisional_try_on_launch');
      expect(redditMin?.minDailyBudget).toBeUndefined();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { CatalogPolicyEngine } from './policy.js';
import { VERB_CATALOG } from './catalog.js';
import { RefusingLimbExecutor } from '../adapters/refusing-tools.js';
import { ToolRefusedError } from '../errors.js';
import { FailClosedApprovalGate } from '../adapters/fail-closed-approval.js';
import { DomainLimbExecutor } from './dispatcher.js';
import { UnconfiguredAdsDomain } from '../domains/ads/unconfigured.js';
import { MemoryResearchStore } from '../research/memory-store.js';
import { UnconfiguredResearchProvider } from '../research/unconfigured.js';
import { SystemClock } from '../adapters/system-clock.js';
import { seedAcceptedResearch } from '../testing/research.js';

const ctx = {
  workspaceId: 'seedbed',
  userId: '11111111-1111-4111-8111-111111111111',
  userSuppliedInput: {
    landingPageUrl: 'https://example.com/offer',
    creative: { type: 'TEXT', headline: 'FAKE headline', body: 'FAKE approved body' },
  },
};

const createArgs = {
  name: 'Spring',
  landingPageUrl: 'https://example.com/offer',
  dailyBudget: 10,
  currency: 'USD',
  platform: 'reddit',
};

describe('limb policy and domain executor', () => {
  const policy = new CatalogPolicyEngine();

  it('allowlists page attach and Ads verbs on Proba ids; generation and analytics stay denied', () => {
    expect(policy.evaluate('page.attach_user_page', { url: 'https://example.com/offer' }, ctx).allowed).toBe(true);
    expect(policy.evaluate('page.generate_page', {}, ctx)).toMatchObject({ allowed: false, code: 'allowlist' });
    expect(policy.evaluate('analytics.compare_metrics', {}, ctx)).toMatchObject({ allowed: false, code: 'allowlist' });
    expect(policy.evaluate('ads.create_campaign', createArgs, ctx).allowed).toBe(true);
    expect(policy.evaluate('research.gather', { url: createArgs.landingPageUrl }, ctx).allowed).toBe(true);
    expect(policy.evaluate('research.accept', { artifactId: 'x', version: 1, inputRevision: 'y' }, ctx)).toMatchObject({
      allowed: false,
      code: 'allowlist',
    });
    expect(
      policy.evaluate('ads.create_campaign', { ...createArgs, landingPageUrl: 'https://evil.example/x' }, ctx)
    ).toMatchObject({ allowed: false, code: 'user_input' });
    expect(policy.evaluate('ads.create_campaign', createArgs, { workspaceId: 'seedbed', userId: ctx.userId })).toMatchObject({
      allowed: false,
      code: 'user_input',
    });
    expect(policy.evaluate('ads.update_campaign', { probaCampaignId: 'proba-1' }, ctx).allowed).toBe(true);
    expect(policy.evaluate('ads.propose_campaign', { platform: 'reddit' }, ctx)).toMatchObject({
      allowed: false,
      code: 'unknown_verb',
    });
    expect(VERB_CATALOG.filter((v) => v.limb === 'ads' && v.allowlisted).map((v) => v.verb)).toEqual([
      'plan',
      'platform_minimums',
      'create_campaign',
      'update_campaign',
      'pause_campaign',
      'resume_campaign',
    ]);
  });

  it('catalogues ads.move_budget but does not allowlist cross-provider movement', () => {
    expect(VERB_CATALOG.some((v) => v.name === 'ads.move_budget' && v.allowlisted === false)).toBe(true);
    expect(
      policy.evaluate('ads.move_budget', { fromPlatform: 'reddit', toPlatform: 'google', amount: 5 }, ctx)
    ).toMatchObject({ allowed: false, code: 'allowlist' });
  });

  it('rejects unknown verbs, extra provider ids, and malformed arguments', () => {
    expect(policy.evaluate('not.a.verb', {}, ctx)).toMatchObject({ allowed: false, code: 'unknown_verb' });
    expect(policy.evaluate('page.attach_user_page', {}, ctx)).toMatchObject({ allowed: false, code: 'schema' });
    expect(
      policy.evaluate('ads.update_campaign', { probaCampaignId: 'p1', providerCampaignId: 'invented' }, ctx)
    ).toMatchObject({ allowed: false, code: 'schema' });
  });

  it('never returns a successful tool result from the refusing executor', async () => {
    const executor = new RefusingLimbExecutor();
    const verb = VERB_CATALOG.find((v) => v.name === 'page.attach_user_page');
    if (!verb) throw new Error('catalog missing attach_user_page');
    await expect(
      executor.execute(
        { callId: 'c1', verb, args: { url: 'https://example.com' }, idempotencyKey: '11111111-1111-4111-8111-111111111111' },
        {
          workspaceId: 'seedbed',
          userId: ctx.userId,
          traceId: '11111111-1111-4111-8111-111111111111',
          signal: new AbortController().signal,
          approval: { status: 'pending' },
          domainState: {},
        }
      )
    ).rejects.toBeInstanceOf(ToolRefusedError);
  });

  it('fails closed when Ads is unconfigured rather than fabricating success', async () => {
    const store = new MemoryResearchStore('test');
    await seedAcceptedResearch(store);
    const executor = new DomainLimbExecutor(new UnconfiguredAdsDomain(), {
      provider: new UnconfiguredResearchProvider(),
      store,
      clock: new SystemClock(),
    });
    const verb = VERB_CATALOG.find((v) => v.name === 'ads.create_campaign');
    if (!verb) throw new Error('catalog missing create_campaign');
    await expect(
      executor.execute(
        { callId: 'c1', verb, args: createArgs, idempotencyKey: '11111111-1111-4111-8111-111111111111' },
        {
          workspaceId: 'seedbed',
          userId: ctx.userId,
          goalId: '11111111-1111-4111-8111-111111111113',
          threadId: '11111111-1111-4111-8111-111111111114',
          traceId: '11111111-1111-4111-8111-111111111111',
          signal: new AbortController().signal,
          approval: {
            status: 'granted',
            resume: { askId: '11111111-1111-4111-8111-111111111111', choice: 'approve' },
          },
          domainState: {},
        }
      )
    ).rejects.toMatchObject({ code: 'tool_refused' });
  });

  it('does not treat a missing Hub resume as approval', () => {
    const gate = new FailClosedApprovalGate();
    const verb = VERB_CATALOG.find((v) => v.name === 'page.attach_user_page');
    if (!verb) throw new Error('catalog missing attach_user_page');
    const intent = {
      askId: '11111111-1111-4111-8111-111111111111',
      runId: '11111111-1111-4111-8111-111111111112',
      workspaceId: 'seedbed',
      verb,
      args: { url: 'https://x' },
      argsHash: 'nope',
      risk: 'medium' as const,
    };
    expect(gate.decide(intent)).toEqual({ status: 'pending' });
    expect(gate.decide(intent, { askId: intent.askId, choice: 'approve' })).toEqual({ status: 'pending' });
  });

  it('injects only operator-approved creative/targeting on create; the model cannot author creative', () => {
    const allowed = policy.evaluate('ads.create_campaign', createArgs, {
      ...ctx,
      userSuppliedInput: { ...ctx.userSuppliedInput, targeting: { communities: ['FAKEsub'] } },
    });
    expect(allowed).toMatchObject({
      allowed: true,
      args: {
        creative: { type: 'TEXT', headline: 'FAKE headline', body: 'FAKE approved body' },
        targeting: { communities: ['FAKEsub'] },
      },
    });
    expect(
      policy.evaluate('ads.create_campaign', { ...createArgs, creative: { type: 'TEXT', headline: 'x', body: 'y' } }, ctx)
    ).toMatchObject({ allowed: false, code: 'schema' });
    expect(
      policy.evaluate('ads.create_campaign', createArgs, { ...ctx, userSuppliedInput: { landingPageUrl: 'https://example.com/offer' } })
    ).toMatchObject({
      allowed: false,
      code: 'creative_missing',
      reason: expect.stringContaining('Draft it with creative.draft_post'),
    });
    expect(
      policy.evaluate('ads.create_campaign', createArgs, {
        ...ctx,
        userSuppliedInput: {
          landingPageUrl: 'https://example.com/offer',
          creative: { type: 'IMAGE', headline: 'h', mediaUrl: 'http://127.0.0.1/x.png' },
        },
      })
    ).toMatchObject({ allowed: false, code: 'user_input' });
  });

  it('create carries the destination URL and the operator-approved CTA (link_data.link and call_to_action come from these)', () => {
    const withCta = (ctaType: string | undefined) =>
      policy.evaluate('ads.create_campaign', { ...createArgs, ctaType: 'LEARN_MORE' }, {
        ...ctx,
        userSuppliedInput: {
          ...ctx.userSuppliedInput,
          creative: { type: 'TEXT', headline: 'h', body: 'b', ...(ctaType ? { ctaType } : {}) },
        },
      });
    expect(withCta('SIGN_UP')).toMatchObject({ allowed: true, args: { landingPageUrl: 'https://example.com/offer', ctaType: 'SIGN_UP' } });
    // An unknown CTA is never forwarded; the model's own value stays.
    expect(withCta('BUY_NOW_PLEASE')).toMatchObject({ allowed: true, args: { ctaType: 'LEARN_MORE' } });
  });

  it('create uses the copy approved for that campaign\'s platform, and never forwards the variants list', () => {
    const creative = {
      type: 'TEXT',
      headline: 'Meta headline',
      body: 'Meta body',
      ctaType: 'LEARN_MORE',
      variants: [{ platform: 'reddit', headline: 'Reddit headline', body: 'Reddit body', ctaType: 'SIGN_UP' }],
    };
    const on = (platform: string) =>
      policy.evaluate('ads.create_campaign', { ...createArgs, platform }, { ...ctx, userSuppliedInput: { ...ctx.userSuppliedInput, creative } } as never);
    const reddit = on('reddit');
    expect(reddit).toMatchObject({ allowed: true, args: { ctaType: 'SIGN_UP', creative: { headline: 'Reddit headline', body: 'Reddit body' } } });
    if (reddit.allowed) expect(reddit.args.creative).not.toHaveProperty('ctaType');
    expect(JSON.stringify(reddit)).not.toContain('variants');
    const meta = on('meta');
    expect(meta).toMatchObject({ allowed: true, args: { creative: { headline: 'Meta headline', body: 'Meta body' } } });
    if (meta.allowed) expect(meta.args.creative).not.toHaveProperty('ctaType');
  });

  it('normalizes string or null maxResults on web.search without rejecting schema', () => {
    expect(policy.evaluate('web.search', { query: 'organic tea ads', maxResults: '6' }, ctx)).toMatchObject({
      allowed: true,
      args: { query: 'organic tea ads', maxResults: 6 },
    });
    expect(policy.evaluate('web.search', { query: 'organic tea ads', maxResults: null }, ctx)).toMatchObject({
      allowed: true,
      args: { query: 'organic tea ads', maxResults: 5 },
    });
  });

  it('accepts optional lifetimeBudget and schedule on ads.create_campaign and lifetimeBudget on ads.update_campaign', () => {
    expect(
      policy.evaluate(
        'ads.create_campaign',
        {
          ...createArgs,
          lifetimeBudget: 50,
          schedule: { startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-08T00:00:00Z' },
        },
        ctx
      )
    ).toMatchObject({
      allowed: true,
      args: {
        lifetimeBudget: 50,
        schedule: { startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-08T00:00:00Z' },
      },
    });
    expect(
      policy.evaluate('ads.update_campaign', { probaCampaignId: 'camp-1', dailyBudget: 5, lifetimeBudget: 35 }, ctx)
    ).toMatchObject({
      allowed: true,
      args: { probaCampaignId: 'camp-1', dailyBudget: 5, lifetimeBudget: 35 },
    });
  });

  it('omits approved Meta interests when creating a Reddit campaign while preserving shared targeting and Meta interests', () => {
    const targetingCtx = {
      ...ctx,
      userSuppliedInput: {
        ...ctx.userSuppliedInput,
        targeting: {
          geolocations: ['GB'],
          languages: ['en'],
          interests: ['Enterprise software', 'Small business'],
        },
      },
    } as never;

    const reddit = policy.evaluate(
      'ads.create_campaign',
      { ...createArgs, platform: 'reddit', targeting: { communities: ['r/discordapp'] } },
      targetingCtx
    );
    expect(reddit).toMatchObject({
      allowed: true,
      args: {
        platform: 'reddit',
        targeting: {
          geolocations: ['GB'],
          languages: ['en'],
          communities: ['r/discordapp'],
        },
      },
    });
    expect((reddit as { args: { targeting?: Record<string, unknown> } }).args.targeting).not.toHaveProperty('interests');

    const meta = policy.evaluate('ads.create_campaign', { ...createArgs, platform: 'meta' }, targetingCtx);
    expect(meta).toMatchObject({
      allowed: true,
      args: {
        platform: 'meta',
        targeting: {
          geolocations: ['GB'],
          languages: ['en'],
          interests: ['Enterprise software', 'Small business'],
        },
      },
    });
  });
});

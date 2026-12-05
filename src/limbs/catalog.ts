/**
 * Fixed limb/verb definitions (invariants). Policies live in `policy.ts`.
 * Vendor-specific Reddit/Microsoft/Google/Meta logic does NOT live here.
 * Ads verbs operate on Proba campaign identity; the Ads domain maps those
 * ids onto provider campaign/ad-group/ad ids below this layer.
 *
 * Ad platform order when a domain service is attached: Reddit and Microsoft
 * first, Google later, Meta last. Those adapters are not in this process.
 * First marketing: user-provided page URL. Page generation is not allowlisted.
 */

import { ADS_TARGETING_DESCRIPTION, ADS_TARGETING_SCHEMA } from './ads-contract.js';
import type { VerbDefinition } from '../types/limbs.js';

function verb(def: VerbDefinition): VerbDefinition {
  return def;
}

export const VERB_CATALOG: readonly VerbDefinition[] = [
  verb({
    limb: 'ads',
    verb: 'plan',
    name: 'ads.plan',
    description:
      'Deterministic campaign planner (read-only arithmetic). Splits the budget across the platforms and days you give it and returns the objective for the goal intent. It knows nothing about platform minimums: get those with ads.platform_minimums (and web.search + web.read when a platform reports none).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['totalBudget', 'currency', 'platforms', 'geolocations'],
      properties: {
        totalBudget: { type: 'number', exclusiveMinimum: 0 },
        currency: { type: 'string', minLength: 3, maxLength: 3 },
        durationDays: { type: 'number', minimum: 1, maximum: 30 },
        platforms: { type: 'array', minItems: 1, items: { type: 'string' } },
        geolocations: { type: 'array', minItems: 1, items: { type: 'string' } },
        hasPixel: { type: 'boolean' },
        pixelVerified: { type: 'boolean' },
        goalIntent: { type: 'string', enum: ['traffic', 'awareness', 'leads', 'sales'] },
        creativeFormat: { type: 'string', enum: ['IMAGE', 'VIDEO', 'TEXT'] },
        requestedCells: { type: 'number', minimum: 1 },
        requestedDailyBudget: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'research',
    verb: 'gather',
    name: 'research.gather',
    description:
      'Fetch source-backed research for the Hub userSuppliedInput landing URL (findings, assumptions, unknowns). Context packets are not a research source. Unconfigured providers fail closed and do not invent citations.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', minLength: 1, maxLength: 2048 },
        lookupUrls: {
          type: 'array',
          maxItems: 3,
          items: { type: 'string', minLength: 1, maxLength: 2048 },
          description:
            'Optional public https URLs (up to 3) to fetch for category or Reddit ad-practice research. Each becomes a lookup-* source.',
        },
      },
    },
    risk: 'medium',
    sideEffecting: true,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'research',
    verb: 'search',
    name: 'web.search',
    description:
      'Search the open web for current ad platform rules, minimum budgets, category context, benchmarks, or audience insights. Read-only; runs without an approval card.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 300 },
        maxResults: { type: 'number', minimum: 1, maximum: 8 },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'research',
    verb: 'read',
    name: 'web.read',
    description:
      'Read one public https page you found (for example from web.search) and get its text: the head plus, when you pass `find`, excerpts around that term. Read-only. Use it to read the platform\'s own documentation and to get a verbatim, dated quote you can cite in plan.minimums. A search result alone is not a source until you have read the page.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 2048 },
        find: { type: 'string', minLength: 2, maxLength: 80, description: 'A term to find on the page (for example the word minimum).' },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'research',
    verb: 'fx_rate',
    name: 'fx.rate',
    description:
      'Read-only. Get a dated reference exchange rate between two currencies. Use it when a platform reports a minimum in the ad account currency and the goal budget is in another currency: convert with this rate (never an assumed one) and list the converted figure in plan.minimums.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['from', 'to'],
      properties: { from: { type: 'string', minLength: 3, maxLength: 3 }, to: { type: 'string', minLength: 3, maxLength: 3 } },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'ads',
    verb: 'platform_minimums',
    name: 'ads.platform_minimums',
    description:
      'Read-only. Ask a connected ad platform (through Ads) for the minimum budgets it reports for the connected ad account, in the account currency. Call it for every candidate platform before you allocate budgets. A platform that exposes none answers ok:false with the reason; then get a dated, quoted source with web.search + web.read instead. Never guess a minimum.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['platform'],
      properties: { platform: { type: 'string', enum: ['meta', 'reddit'] } },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'research',
    verb: 'accept',
    name: 'research.accept',
    description:
      'Hub-mediated acceptance of the current research artifact version. Not offered to the model. Edits invalidate acceptance.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['artifactId', 'version', 'inputRevision'],
      properties: {
        artifactId: { type: 'string', minLength: 1, maxLength: 64 },
        version: { type: 'number' },
        inputRevision: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
  }),
  verb({
    limb: 'page',
    verb: 'attach_user_page',
    name: 'page.attach_user_page',
    description: 'Record a user-provided landing page URL on the Proba goal. Does not generate a page or call an ad network.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: { type: 'string', minLength: 1, maxLength: 2048 },
      },
    },
    risk: 'medium',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
  }),
  verb({
    limb: 'page',
    verb: 'generate_page',
    name: 'page.generate_page',
    description: 'Generate a marketing page. Not allowlisted.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: false,
  }),
  verb({
    limb: 'creative',
    verb: 'list_assets',
    name: 'creative.list_assets',
    description:
      'Reuse-first image review. Returns the workspace library (past generated and saved assets with title, description, prompt, tags, aspect ratio, curation status) AND pageImages: the operator page\'s own validated images (og:image etc.) with size and the page\'s alt text. Judge each against your hook and the image cases: reuse one that shows the reader\'s pain or outcome and is good enough; generate only when none passes. Required before creative.generate_media.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: ['image', 'video'], description: 'Filter by image or video.' },
        query: { type: 'string', maxLength: 200, description: 'Search title, description, prompt, or tags.' },
        tag: { type: 'string', maxLength: 64, description: 'Filter by exact tag.' },
        useCase: { type: 'string', maxLength: 64, description: 'Filter by use case (e.g. awareness, traffic, leads, retargeting).' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'creative',
    verb: 'generate_media',
    name: 'creative.generate_media',
    description:
      'Generate or fetch high-class ad images and short videos (via fal.ai FLUX / Kling or Pexels stock), save them with rich merchandising metadata to the Asset Service, and return a hosted HTTPS URL + assetId. Call creative.list_assets first to check if a suitable asset already exists.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'prompt', 'title', 'description', 'justification', 'evidence'],
      properties: {
        kind: { type: 'string', enum: ['image', 'video'], description: 'Generate an image or a short ad video.' },
        justification: {
          type: 'string',
          enum: ['no_usable_site_image', 'format_mismatch', 'existing_asset_rejected_quality', 'user_requested'],
          description:
            'Why nothing existing is used: no_usable_site_image (list_assets returned no images), format_mismatch, existing_asset_rejected_quality (you reviewed them and none fits the hook or is good enough), user_requested (only when the operator asked for a new image).',
        },
        evidence: {
          type: 'string',
          minLength: 20,
          maxLength: 1000,
          description: 'Name the library assets and page images you reviewed (assetId or url) and why each does not fit the hook.',
        },
        prompt: {
          type: 'string',
          minLength: 3,
          maxLength: 1000,
          description: 'Structured art-direction prompt: [Camera/shot] + [Authentic subject/product action] + [Natural/UGC lighting] + [Negative constraints: no garbled embedded text, no plastic stock gloss].',
        },
        title: { type: 'string', minLength: 2, maxLength: 200, description: 'Short descriptive asset title for the Studio library.' },
        description: {
          type: 'string',
          minLength: 10,
          maxLength: 2000,
          description: 'Detailed visual & merchandising description (subject, mood, setting, colors, ideal audience/angle) so Brain can reuse this asset without vision.',
        },
        tags: {
          type: 'array',
          maxItems: 16,
          items: { type: 'string', minLength: 1, maxLength: 64 },
          description: 'Searchable merchandising tags (e.g. ["saas", "founder", "warm-lighting", "product-demo"]).',
        },
        visualStyle: { type: 'string', maxLength: 120, description: 'e.g. "ugc-handheld", "editorial-studio", "minimalist-product".' },
        brandElements: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string', minLength: 1, maxLength: 120 },
          description: 'Brand cues visible or represented in this asset.',
        },
        useCases: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', minLength: 1, maxLength: 64 },
          description: 'Best-fit campaign goals/placements (e.g. ["awareness", "traffic", "meta-feed", "reels"]).',
        },
        aspectRatio: {
          type: 'string',
          enum: ['1:1', '4:5', '9:16', '16:9'],
          description: 'Aspect ratio of the asset: 4:5, 9:16, 1:1 or 16:9 (platform placement specs).',
        },
        quality: { type: 'string', enum: ['fast', 'high'], description: 'fast (economical default) or high (studio quality).' },
        source: {
          type: 'string',
          enum: ['auto', 'ai', 'stock'],
          description:
            'auto tries free stock (Pexels) first if configured, then fal.ai. Use stock to inspect free internet media first; use ai only for out-of-the-box bespoke concepts when brand/stock assets are insufficient.',
        },
        searchQuery: {
          type: 'string',
          minLength: 2,
          maxLength: 100,
          description: 'Short 2-5 keyword query when searching free stock (e.g. "enterprise team collaboration").',
        },
        sourceImageUrl: {
          type: 'string',
          minLength: 1,
          maxLength: 2048,
          description: 'Optional image URL to animate into a video (image-to-video).',
        },
        parentAssetId: {
          type: 'string',
          maxLength: 128,
          description: 'Optional assetId of the source image when creating an image-to-video variant.',
        },
        durationSeconds: { type: 'number', enum: [5, 10], description: 'Video length in seconds (5 or 10).' },
      },
    },
    risk: 'low',
    sideEffecting: true,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'creative',
    verb: 'draft_post',
    name: 'creative.draft_post',
    description:
      'Propose a campaign plan & creative card (copy + visual media + CTA + optional targeting + plan defaults) for either reddit or meta (Facebook & Instagram) from the goal, the operator page and the ACCEPTED research. For reddit: write plain, specific post copy. For meta: craft visual-first creative (headline of 40 characters or fewer that states the benefit; body whose first line names a specific problem the reader has or asks about it, never a company description; imageUrl or videoUrl, ctaType, and visualBrief). Offers (free assessment, demo, trial, discount) only if the landing page states them, cited in claims. When the goal or connected ad accounts include Meta or multiple platforms, propose plan.platform accordingly (and draft separate cards for reddit and meta when targeting both). Never invent URLs or ungrounded factual claims.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['headline', 'body'],
      properties: {
        headline: { type: 'string', minLength: 1, maxLength: 300 },
        body: { type: 'string', minLength: 1, maxLength: 10000 },
        rationale: { type: 'string', maxLength: 1000, description: 'Why this angle fits the goal and audience (shown to the operator).' },
        claims: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['text', 'findingId'],
            properties: { text: { type: 'string', maxLength: 300 }, findingId: { type: 'string', maxLength: 128 } },
          },
        },
        variants: {
          type: 'array',
          maxItems: 3,
          description:
            'Native copy for every OTHER platform in plan.cells (the top-level headline/body is plan.platform\'s). Each platform gets its own hook, headline and primary text written for how people read that platform; never reuse one platform\'s copy on another.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['platform', 'headline', 'body'],
            properties: {
              platform: { type: 'string', enum: ['meta', 'reddit'] },
              headline: { type: 'string', minLength: 1, maxLength: 300 },
              body: { type: 'string', minLength: 1, maxLength: 10000 },
              ctaType: { type: 'string', enum: ['LEARN_MORE', 'WATCH_NOW', 'VIEW_MORE', 'SIGN_UP', 'SHOP_NOW', 'GET_QUOTE', 'DOWNLOAD', 'SUBSCRIBE', 'APPLY_NOW'] },
            },
          },
        },
        landingPageUrl: { type: 'string', minLength: 1, maxLength: 2048 },
        imageUrl: {
          type: 'string',
          minLength: 1,
          maxLength: 2048,
          description:
            'The image you chose: a library asset or page image from creative.list_assets, or the URL creative.generate_media returned. Omit for no image (nothing is attached automatically).',
        },
        imageDecision: {
          type: 'object',
          additionalProperties: false,
          required: ['choice', 'reason'],
          description: 'Required with imageUrl: how the image was chosen, recorded on the run.',
          properties: {
            choice: { type: 'string', enum: ['reused_asset', 'page_image', 'generated'] },
            assetId: { type: 'string', maxLength: 128 },
            reason: { type: 'string', minLength: 10, maxLength: 600, description: 'Why this image fits the hook (and, if generated, why nothing existing did).' },
          },
        },
        videoUrl: {
          type: 'string',
          minLength: 1,
          maxLength: 2048,
          description: 'Optional HTTPS video URL (MP4/MOV/WebM) for Meta/Reddit video creatives.',
        },
        ctaType: {
          type: 'string',
          enum: ['LEARN_MORE', 'WATCH_NOW', 'VIEW_MORE', 'SIGN_UP', 'SHOP_NOW', 'GET_QUOTE', 'DOWNLOAD', 'SUBSCRIBE', 'APPLY_NOW'],
          description: 'Call-to-action button for visual/Meta/Reddit ads.',
        },
        visualBrief: {
          type: 'string',
          maxLength: 2000,
          description: 'Creative art-direction note (<= 2000 chars) describing the visual composition or hero image/video angle.',
        },
        targeting: {
          ...ADS_TARGETING_SCHEMA,
          description: `Your proposed targeting, chosen from the goal, page and research; explain each in plan.reasons. ${ADS_TARGETING_DESCRIPTION}`,
        },
        plan: {
          type: 'object',
          description:
            'The operator only set the goal and the lifetime total; you decide the rest (do not invent floors or ask the operator for platforms, cell count, targeting, copy or creatives): platform (reddit | meta), successMetric (clicks|ctr|cpc|landing_page_views|signups|conversions), successTarget (number over the run), durationDays, dailyBudget (goal currency, inside the spend caps; the total across cells), cells (optional: [{platform, dailyBudget, stage?}] as many as you choose, summing to dailyBudget (the operator lifetime total divided by durationDays); minimums (required for every platform in the plan: [{platform, source: platform_api|research|provisional_try_on_launch|unavailable, minDailyBudget, field (platform_api: the field name from ads.platform_minimums; when the platform currency differs from the goal currency, minDailyBudget is that field converted with fx.rate), url + quote + sourceAmount + sourceCurrency (research: a page you read with web.read; the quote must be verbatim), note}]; checked against your tool results this run; source provisional_try_on_launch keeps a connected platform in the plan when ads.platform_minimums returned not_exposed_by_platform_api or provider_error and no cached/research minimum exists—the minimum is verified at launch, ad-domain retry handles refusals, and run-loop auto-rebalance reallocates to platforms that succeed; source unavailable is only for platforms that truly cannot run); stage 2 = staged rollout, launched only on an approved expansion; platform = a stage-1 cell), evidence [{decision (a short whole-phrase card title, at most 80 characters), source: example|research|metrics, ref, note}] (ref = a context item ref or an accepted research finding id), confidence (low|medium|high; low when nothing relevant was found), reasons {field: "chose X because Y"; reasons.platforms and reasons.rollout explain the platform and staging choice}.',
        },
      },
    },
    risk: 'medium',
    sideEffecting: false,
    requiresApproval: true,
    allowlisted: true,
  }),
  verb({
    limb: 'ads',
    verb: 'create_campaign',
    name: 'ads.create_campaign',
    description:
      'Create a Proba campaign blueprint (identity, budget, user-provided landing page, platform intent). The Ads domain maps to provider resources; this is not a raw provider pass-through. It is always created PAUSED with a lifetime cap and an end date; nothing delivers or spends until the operator activates it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'landingPageUrl', 'dailyBudget', 'currency', 'platform'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200 },
        landingPageUrl: { type: 'string', minLength: 1, maxLength: 2048 },
        dailyBudget: { type: 'number' },
        lifetimeBudget: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Optional lifetime budget cap in campaign currency.',
        },
        currency: { type: 'string', minLength: 3, maxLength: 3 },
        platform: { type: 'string', enum: ['reddit', 'microsoft', 'google', 'meta'] },
        bidStrategy: {
          type: 'string',
          enum: ['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'COST_CAP'],
          description:
            'Bidding strategy chosen for this campaign (e.g. LOWEST_COST_WITHOUT_CAP for open learning/delivery, or LOWEST_COST_WITH_BID_CAP / COST_CAP paired with bidAmount).',
        },
        bidAmount: {
          type: 'number',
          description: 'Optional bid cap or cost cap in campaign currency when using a capped bidStrategy.',
        },
        objective: {
          type: 'string',
          enum: ['OUTCOME_TRAFFIC', 'OUTCOME_AWARENESS', 'OUTCOME_ENGAGEMENT', 'OUTCOME_LEADS', 'OUTCOME_SALES'],
          description: 'Campaign objective chosen for the goal (e.g. OUTCOME_TRAFFIC or OUTCOME_AWARENESS).',
        },
        optimizationGoal: {
          type: 'string',
          enum: ['LINK_CLICKS', 'LANDING_PAGE_VIEWS', 'IMPRESSIONS', 'REACH', 'OFFSITE_CONVERSIONS'],
          description: 'Delivery optimization goal matching the goal and tracking readiness.',
        },
        billingEvent: {
          type: 'string',
          enum: ['IMPRESSIONS', 'LINK_CLICKS'],
          description: 'Billing event for ad set delivery (e.g. IMPRESSIONS).',
        },
        ctaType: {
          type: 'string',
          enum: ['LEARN_MORE', 'WATCH_NOW', 'VIEW_MORE', 'SIGN_UP', 'SHOP_NOW', 'GET_QUOTE', 'DOWNLOAD', 'SUBSCRIBE', 'APPLY_NOW'],
          description: 'Call-to-action button matching what the landing page offers.',
        },
        targeting: {
          ...ADS_TARGETING_SCHEMA,
          description: `Optional extra targeting. The operator-approved targeting is always applied as approved and cannot be replaced here. ${ADS_TARGETING_DESCRIPTION}`,
        },
        schedule: {
          type: 'object',
          additionalProperties: false,
          properties: {
            startTime: { type: 'string', minLength: 1, maxLength: 64 },
            endTime: { type: 'string', minLength: 1, maxLength: 64 },
            windows: {
              type: 'array',
              maxItems: 14,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['startDay', 'endDay', 'startHour', 'endHour'],
                properties: {
                  startDay: { type: 'integer', minimum: 0, maximum: 6 },
                  endDay: { type: 'integer', minimum: 0, maximum: 6 },
                  startHour: { type: 'integer', minimum: 0, maximum: 23 },
                  endHour: { type: 'integer', minimum: 0, maximum: 23 },
                },
              },
            },
          },
          description: 'Optional campaign schedule (ISO-8601 startTime / endTime, plus optional dayparting windows for B2B/time-sensitive offers).',
        },
      },
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
    platforms: ['reddit', 'microsoft', 'google', 'meta'],
  }),
  verb({
    limb: 'ads',
    verb: 'update_campaign',
    name: 'ads.update_campaign',
    description:
      'Update a Proba campaign by probaCampaignId. The Ads domain must target mapped provider campaign/ad-group/ad ids; do not pass invented provider ids.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['probaCampaignId'],
      properties: {
        probaCampaignId: { type: 'string', minLength: 1, maxLength: 128 },
        name: { type: 'string', minLength: 1, maxLength: 200 },
        dailyBudget: { type: 'number' },
        lifetimeBudget: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Optional lifetime budget cap in campaign currency.',
        },
        landingPageUrl: { type: 'string', minLength: 1, maxLength: 2048 },
      },
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
    platforms: ['reddit', 'microsoft', 'google', 'meta'],
  }),
  verb({
    limb: 'ads',
    verb: 'pause_campaign',
    name: 'ads.pause_campaign',
    description: 'Pause a Proba campaign by probaCampaignId. Domain maps to the provider resource.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['probaCampaignId'],
      properties: {
        probaCampaignId: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
    platforms: ['reddit', 'microsoft', 'google', 'meta'],
  }),
  verb({
    limb: 'ads',
    verb: 'move_budget',
    name: 'ads.move_budget',
    description:
      'Explicit cross-provider or cross-account budget movement. Not a side effect of pause/cap. Not allowlisted in this slice.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['fromPlatform', 'toPlatform', 'amount'],
      properties: {
        fromPlatform: { type: 'string', enum: ['reddit', 'microsoft', 'google', 'meta'] },
        toPlatform: { type: 'string', enum: ['reddit', 'microsoft', 'google', 'meta'] },
        amount: { type: 'number' },
      },
    },
    risk: 'high',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: false,
    platforms: ['reddit', 'microsoft', 'google', 'meta'],
  }),
  verb({
    limb: 'ads',
    verb: 'resume_campaign',
    name: 'ads.resume_campaign',
    description: 'Resume a Proba campaign by probaCampaignId. Domain maps to the provider resource.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['probaCampaignId'],
      properties: {
        probaCampaignId: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    risk: 'medium',
    sideEffecting: true,
    requiresApproval: true,
    allowlisted: true,
    platforms: ['reddit', 'microsoft', 'google', 'meta'],
  }),
  verb({
    limb: 'analytics',
    verb: 'compare_metrics',
    name: 'analytics.compare_metrics',
    description: 'Read-only campaign metrics. Prefer the context bridge analytics_compare need.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: false,
  }),
  verb({
    limb: 'analytics',
    verb: 'review_campaign',
    name: 'analytics.review_campaign',
    description:
      'Campaign review note (campaign.optimize). Call exactly once per review: what is working, what is not, whether to change anything NOW or wait, and when to look again. Be realistic, not aggressive: give changes time to work unless something is urgent (disapproval, runaway spend, budget nearly gone). Use only the audited metrics in context; unknown stays unknown.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'decision', 'whyNowOrNotYet', 'nextCheckInHours', 'nextCheckReason'],
      properties: {
        probaCampaignId: { type: 'string', maxLength: 128 },
        summary: { type: 'string', minLength: 1, maxLength: 600, description: 'Plain summary of how the campaign is doing, from the audited numbers in context.' },
        working: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
        notWorking: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
        whyNowOrNotYet: { type: 'string', minLength: 1, maxLength: 400, description: 'Why you change something now, or why it is too early (sample size, learning period, a recent change still settling).' },
        change: {
          type: 'object',
          additionalProperties: false,
          required: ['action'],
          description: 'Optional reversible change: pause, or lower the daily budget. Goes to the operator/policy as a proposal; never executed by this call. Increases and new launches are not reviewer changes.',
          properties: { action: { type: 'string', enum: ['pause', 'lower_budget'] }, dailyBudget: { type: 'number', exclusiveMinimum: 0 } },
        },
        nextCheckInHours: { type: 'number', exclusiveMinimum: 0, description: 'When you want to look again. Kept inside the operator bounds.' },
        nextCheckReason: { type: 'string', minLength: 1, maxLength: 200 },
        decision: { type: 'string', enum: ['keep', 'change', 'wait'] },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'analytics',
    verb: 'report_checkpoint',
    name: 'analytics.report_checkpoint',
    description:
      'Checkpoint report (report.checkpoint) on day 3, day 7 and at the end: target vs actual for the approved success metric, on track or not, and a continue / adjust / stop recommendation with up to 5 tweaks. actual must come from the audited metrics in context, or be null with status unknown. stop needs change {action:"pause"}.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['checkpoint', 'metric', 'status', 'recommendation', 'summary', 'whyNowOrNotYet', 'nextCheckInHours', 'nextCheckReason'],
      properties: {
        checkpoint: { type: 'string', enum: ['day3', 'day7', 'final'] },
        metric: { type: 'string', maxLength: 64 },
        target: { type: ['number', 'null'] },
        actual: { type: ['number', 'null'] },
        status: { type: 'string', enum: ['ahead', 'on_track', 'behind', 'unknown'] },
        recommendation: { type: 'string', enum: ['continue', 'adjust', 'stop'] },
        tweaks: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
        decision: { type: 'string', enum: ['keep', 'change', 'wait'] },
        probaCampaignId: { type: 'string', maxLength: 128 },
        summary: { type: 'string', minLength: 1, maxLength: 600, description: 'Plain summary of how the campaign is doing, from the audited numbers in context.' },
        working: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
        notWorking: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
        whyNowOrNotYet: { type: 'string', minLength: 1, maxLength: 400, description: 'Why you change something now, or why it is too early (sample size, learning period, a recent change still settling).' },
        change: {
          type: 'object',
          additionalProperties: false,
          required: ['action'],
          description: 'Optional reversible change: pause, or lower the daily budget. Goes to the operator/policy as a proposal; never executed by this call. Increases and new launches are not reviewer changes.',
          properties: { action: { type: 'string', enum: ['pause', 'lower_budget'] }, dailyBudget: { type: 'number', exclusiveMinimum: 0 } },
        },
        nextCheckInHours: { type: 'number', exclusiveMinimum: 0, description: 'When you want to look again. Kept inside the operator bounds.' },
        nextCheckReason: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'creative',
    verb: 'search_cases',
    name: 'creative.search_cases',
    description:
      'Search for verified creative case studies to learn from when drafting. Returns up to 4 relevant examples with weak/strong copy, why it works, and principles. Use mid-plan when you need creative inspiration or guidance.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 300, description: 'What to search for (e.g. "SaaS developer tools traffic campaign")' },
        platform: { type: 'string', enum: ['reddit', 'meta'], description: 'Optional platform filter' },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'creative',
    verb: 'save_learning',
    name: 'creative.save_learning',
    description:
      'Save a creative learning from your research as a case study for future use. Use when you read competitor ads, landing pages, or niche examples and extract a reusable principle. Rate-limited to 3 saves per run.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'situation', 'strong_example', 'why_it_works', 'principles'],
      properties: {
        title: { type: 'string', minLength: 5, maxLength: 100, description: 'Short title for this case study' },
        situation: {
          type: 'object',
          additionalProperties: false,
          required: ['businessType', 'audience', 'goal', 'platform', 'proofAvailable'],
          properties: {
            businessType: { type: 'string', minLength: 2, maxLength: 100, description: 'Type of business (e.g. "B2B SaaS")' },
            stage: { type: 'string', minLength: 2, maxLength: 50, description: 'Optional business stage (e.g. "early-stage", "growth")' },
            audience: { type: 'string', minLength: 2, maxLength: 100, description: 'Target audience (e.g. "developers")' },
            goal: { type: 'string', minLength: 2, maxLength: 100, description: 'Campaign goal (e.g. "traffic", "signups")' },
            platform: { type: 'string', minLength: 2, maxLength: 50, description: 'Ad platform (e.g. "reddit", "meta")' },
            proofAvailable: {
              type: 'string',
              minLength: 1,
              maxLength: 100,
              description: 'What proof/evidence exists, e.g. "customer reviews", or "none"',
            },
          },
          description: 'Context where this case applies',
        },
        weak_example: { type: 'string', minLength: 10, maxLength: 500, description: 'Optional example of weak/generic copy' },
        strong_example: { type: 'string', minLength: 10, maxLength: 500, description: 'Example of strong/specific copy' },
        why_it_works: { type: 'string', minLength: 10, maxLength: 500, description: 'Why the strong example is better' },
        principles: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 100 }, description: 'Key principles from this case (max 20)' },
        outcome: { type: 'string', maxLength: 200, description: 'Optional outcome/result (e.g. "CTR 2.3%")' },
        source_ref: { type: 'string', maxLength: 500, description: 'Optional reference to the source (URL, campaign ID, etc.)' },
      },
    },
    risk: 'low',
    sideEffecting: true,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'geo',
    verb: 'brand_audit',
    name: 'geo.brand_audit',
    description:
      'Audit how visible the brand is across AI answer engines (ChatGPT, Gemini, Claude, Perplexity) using buyer-intent prompts you generate from the Goal and research. Returns overall Visibility Score, engine breakdown, cited URLs (e.g. Reddit threads), a Document of Information (crawlability, llms.txt, FAQ JSON-LD, comparison briefs, organic threads), and Decision Proposals (e.g. Reddit campaign).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['brandName', 'domain', 'prompts'],
      properties: {
        brandName: { type: 'string', minLength: 1, maxLength: 120 },
        domain: { type: 'string', minLength: 3, maxLength: 256 },
        competitors: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', minLength: 1, maxLength: 120 },
          description: 'Up to 8 competitor brands to compare share-of-AI-voice against.',
        },
        prompts: {
          type: 'array',
          minItems: 1,
          maxItems: 15,
          items: { type: 'string', minLength: 3, maxLength: 300 },
          description: 'Buyer-intent prompts (e.g. "best X for Y", "Brand vs Competitor") to test across AI engines.',
        },
        engines: {
          type: 'array',
          maxItems: 4,
          items: { type: 'string', enum: ['chatgpt', 'gemini', 'claude', 'perplexity'] },
        },
      },
    },
    risk: 'low',
    sideEffecting: false,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'brain',
    verb: 'flag_learning_need',
    name: 'brain.flag_learning_need',
    description:
      'Flag a learning need when you notice a gap: weak/no matching cases, unsure of a platform rule, campaign underperformed vs expectation, operator rejected/edited plan. Max 2 per run. The scheduler will start a learning run when needs exist.',
    parameters: {
      type: 'object',
      required: ['topic', 'why'],
      properties: {
        topic: {
          type: 'string',
          maxLength: 200,
          description: 'What knowledge gap you noticed (e.g. "Meta Reels targeting best practices", "Reddit performance benchmarks for SaaS")',
        },
        why: {
          type: 'string',
          maxLength: 500,
          description: 'Why this matters and what triggered the need (e.g. "No cases matched Reels + cold audience", "Operator rejected plan citing Reddit underperformed")',
        },
        evidence: {
          type: 'string',
          maxLength: 300,
          description: 'Supporting evidence (optional): search results, campaign metrics, operator feedback',
        },
        platform: {
          type: 'string',
          enum: ['meta', 'reddit', 'google', 'tiktok'],
          description: 'Platform if platform-specific need',
        },
      },
    },
    risk: 'low',
    sideEffecting: true,
    requiresApproval: false,
    allowlisted: true,
  }),
  verb({
    limb: 'brain',
    verb: 'resolve_learning_need',
    name: 'brain.resolve_learning_need',
    description:
      'Resolve a learning need after researching it: mark as learned (you found and saved the answer) or dismissed (not actionable/relevant). Called during learning runs.',
    parameters: {
      type: 'object',
      required: ['id', 'outcome'],
      properties: {
        id: {
          type: 'string',
          description: 'Need ID from the learning run brief',
        },
        outcome: {
          type: 'string',
          enum: ['learned', 'dismissed'],
          description: 'learned: researched and saved the answer. dismissed: not actionable or relevant after investigation.',
        },
        note: {
          type: 'string',
          maxLength: 300,
          description: 'Brief note on what you learned or why dismissed',
        },
      },
    },
    risk: 'low',
    sideEffecting: true,
    requiresApproval: false,
    allowlisted: true,
  }),
];

export function verbByName(name: string): VerbDefinition | undefined {
  return VERB_CATALOG.find((v) => v.name === name || v.verb === name);
}

export function llmToolDefinitions(): Array<{ name: string; description: string; parameters: Record<string, unknown> }> {
  return VERB_CATALOG.filter((v) => v.allowlisted && v.name !== 'research.accept').map((v) => ({
    name: v.name,
    description: v.description,
    parameters: v.parameters,
  }));
}

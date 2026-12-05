/**
 * The targeting shape Ads applies, as the model sees it. The authority is Ads itself: every
 * creative.draft_post targeting and every ads.create_campaign is checked live against Ads'
 * /v1/campaign-validate before the operator is asked (run-loop adsContractRefusal). This schema
 * only tells the model the rules up front so it does not waste a turn.
 */
export const ADS_LANGUAGES = [
  'AR', 'CS', 'DA', 'DE', 'EL', 'EN', 'ES', 'FI', 'FR', 'HU', 'IT', 'JA', 'KO', 'NL', 'NO', 'PL', 'PT', 'RO', 'SV', 'VI', 'ZH',
] as const;

export const REDDIT_PLATFORMS = ['ALL', 'DESKTOP', 'MOBILE_NATIVE', 'MOBILE_WEB', 'MOBILE_WEB_3X', 'SHREDTOP'] as const;

export const ADS_TARGETING_FIELDS: Readonly<Record<'meta' | 'reddit', readonly string[]>> = {
  meta: ['geolocations', 'interests', 'ageMin', 'ageMax', 'languages', 'gender'],
  reddit: [
    'communities', 'excludedCommunities', 'geolocations', 'excludedGeolocations', 'interests', 'keywords',
    'excludedKeywords', 'platforms', 'locations', 'gender', 'languages', 'expandTargeting', 'customAudienceIds', 'excludedCustomAudienceIds',
  ],
};

export const ADS_TARGETING_DESCRIPTION =
  `Audience targeting Ads applies exactly or refuses before the operator is asked (nothing is dropped). ` +
  `meta fields: ${ADS_TARGETING_FIELDS.meta.join(', ')}. reddit fields: ${ADS_TARGETING_FIELDS.reddit.join(', ')}. ` +
  `geolocations/excludedGeolocations: ISO-2 country codes (GB, US). languages: uppercase codes (${ADS_LANGUAGES.join(', ')}). ` +
  `ageMin/ageMax: whole years 18-65 (meta only). interests: Meta interest names, or Reddit interest ids (e.g. technology_v3). ` +
  `platforms (reddit device filter): ${REDDIT_PLATFORMS.join(', ')}. locations (reddit placement): FEED, COMMENTS_PAGE. ` +
  `Use excludedCommunities/excludedKeywords/excludedGeolocations to prevent wasted spend on off-target audiences. ` +
  `No other keys: put reasoning (e.g. a cell hypothesis) in plan.reasons, not in targeting.`;

const strings = (maxItems: number) => ({ type: 'array', maxItems, items: { type: 'string', minLength: 1, maxLength: 128 } });

export const ADS_TARGETING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: ADS_TARGETING_DESCRIPTION,
  properties: {
    geolocations: strings(200),
    excludedGeolocations: strings(200),
    interests: strings(200),
    communities: strings(400),
    excludedCommunities: strings(400),
    keywords: strings(1000),
    excludedKeywords: strings(1000),
    platforms: { type: 'array', maxItems: 7, items: { type: 'string', enum: [...REDDIT_PLATFORMS] } },
    locations: { type: 'array', items: { type: 'string', enum: ['FEED', 'COMMENTS_PAGE'] } },
    languages: { type: 'array', maxItems: 21, items: { type: 'string', enum: [...ADS_LANGUAGES] } },
    gender: { type: 'string', enum: ['FEMALE', 'MALE'] },
    ageMin: { type: 'integer', minimum: 18, maximum: 65 },
    ageMax: { type: 'integer', minimum: 18, maximum: 65 },
    expandTargeting: { type: 'boolean' },
    customAudienceIds: strings(100),
    excludedCustomAudienceIds: strings(100),
  },
} as const;

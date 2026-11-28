import { describe, expect, it } from 'vitest';
import { RecordingAdsDomain } from '../testing/doubles.js';
import { CatalogPolicyEngine } from '../limbs/policy.js';
import { verbByName } from '../limbs/catalog.js';
import { ADS_LANGUAGES } from '../limbs/ads-contract.js';
import { adsContractRefusal } from './run-loop.js';

const req = { workspaceId: 'ws', userId: '00000000-0000-4000-8000-000000000001', goalId: '00000000-0000-4000-8000-000000000002' };

describe('Ads contract is checked before the operator is asked', () => {
  it('a create Ads would refuse is refused with Ads own reason, and nothing is executed', async () => {
    const ads = new RecordingAdsDomain();
    ads.validateResult = { ok: false, code: 'invalid_request', message: 'targeting.ageMin cannot be applied on reddit' };
    const refusal = await adsContractRefusal({ ads }, req, 'ads.create_campaign', { platform: 'reddit', targeting: { ageMin: 18 } });
    expect(refusal).toEqual({ code: 'invalid_request', message: 'targeting.ageMin cannot be applied on reddit' });
    expect(ads.validateCalls[0]?.args).toMatchObject({ platform: 'reddit', targeting: { ageMin: 18 } });
    expect(ads.calls).toHaveLength(0);
  });

  it('a plan card with targeting is checked against its platform; without a platform it is refused', async () => {
    const ads = new RecordingAdsDomain();
    expect(await adsContractRefusal({ ads }, req, 'creative.draft_post', { targeting: { geolocations: ['GB'] }, plan: { platform: 'meta' } })).toBeNull();
    expect(ads.validateCalls[0]).toMatchObject({ platform: 'meta', targeting: { geolocations: ['GB'] } });
    expect(await adsContractRefusal({ ads }, req, 'creative.draft_post', { targeting: { geolocations: ['GB'] } })).toMatchObject({ code: 'invalid_request' });
    expect(await adsContractRefusal({ ads }, req, 'creative.draft_post', { headline: 'no targeting' })).toBeNull();
  });

  it('other verbs are not affected', async () => {
    const ads = new RecordingAdsDomain();
    ads.validateResult = { ok: false, code: 'x', message: 'x' };
    expect(await adsContractRefusal({ ads }, req, 'research.gather', {})).toBeNull();
  });

  it('approved targeting wins: a create cannot replace or drop an approved field', () => {
    const engine = new CatalogPolicyEngine();
    const url = 'https://example.com/page';
    const decision = engine.evaluate(
      'ads.create_campaign',
      { name: 'n', landingPageUrl: url, dailyBudget: 5, currency: 'GBP', platform: 'meta', targeting: { geolocations: ['US'], interests: ['Extra'] } },
      {
        workspaceId: req.workspaceId,
        userId: req.userId,
        userSuppliedInput: {
          landingPageUrl: url,
          creative: { type: 'IMAGE', headline: 'h', body: 'b', mediaUrl: 'https://example.com/a.png' },
          targeting: { geolocations: ['GB'], ageMin: 18, ageMax: 44, languages: ['EN'] },
        } as never,
      }
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.args.targeting).toEqual({ geolocations: ['GB'], ageMin: 18, ageMax: 44, languages: ['EN'], interests: ['Extra'] });
  });

  it('the model is told the exact targeting shape: no free-form keys, uppercase languages, age bounds', () => {
    for (const name of ['ads.create_campaign', 'creative.draft_post']) {
      const targeting = (verbByName(name)!.parameters as { properties: Record<string, Record<string, unknown>> }).properties.targeting!;
      expect(targeting.additionalProperties).toBe(false);
      const props = targeting.properties as Record<string, { items?: { enum?: string[] } }>;
      expect(props.languages?.items?.enum).toEqual([...ADS_LANGUAGES]);
      expect(Object.keys(props)).toEqual(expect.arrayContaining(['ageMin', 'ageMax', 'geolocations', 'interests']));
      expect(Object.keys(props)).not.toContain('cellHypothesis');
    }
  });
});

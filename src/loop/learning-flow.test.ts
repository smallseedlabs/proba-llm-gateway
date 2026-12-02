import { describe, expect, it } from 'vitest';
import {
  checkLearningVerbAllowed,
  checkSourceAllowed,
  updateLearningConstraints,
  checkLearningBudget,
  LEARNING_ALLOWED_VERBS,
} from './learning-flow.js';

describe('learning-flow', () => {
  describe('checkLearningVerbAllowed', () => {
    it('allows read-only and save verbs', () => {
      expect(checkLearningVerbAllowed('web.read')).toBe(true);
      expect(checkLearningVerbAllowed('web.search')).toBe(true);
      expect(checkLearningVerbAllowed('creative.save_learning')).toBe(true);
      expect(checkLearningVerbAllowed('analytics.compare_metrics')).toBe(true);
    });

    it('refuses spend and campaign verbs', () => {
      expect(checkLearningVerbAllowed('ads.create_campaign')).toBe(false);
      expect(checkLearningVerbAllowed('ads.update_campaign')).toBe(false);
      expect(checkLearningVerbAllowed('ads.pause_campaign')).toBe(false);
      expect(checkLearningVerbAllowed('creative.generate_media')).toBe(false);
    });

    it('LEARNING_ALLOWED_VERBS contains only safe verbs', () => {
      const spendVerbs = ['ads.create_campaign', 'ads.update_campaign', 'creative.generate_media'];
      for (const verb of LEARNING_ALLOWED_VERBS) {
        expect(spendVerbs).not.toContain(verb);
      }
    });
  });

  describe('checkSourceAllowed', () => {
    const allowlist = [
      'https://www.facebook.com/business/',
      'https://redditinc.com/',
    ];

    it('allows URLs matching allowlist prefixes', () => {
      expect(checkSourceAllowed('https://www.facebook.com/business/news/ads', allowlist)).toBe(true);
      expect(checkSourceAllowed('https://redditinc.com/policies/ads-2026', allowlist)).toBe(true);
    });

    it('refuses URLs not on allowlist', () => {
      expect(checkSourceAllowed('https://random-blog.com/article', allowlist)).toBe(false);
      expect(checkSourceAllowed('https://evil.com/inject', allowlist)).toBe(false);
    });

    it('handles case-insensitive matching', () => {
      expect(checkSourceAllowed('HTTPS://WWW.FACEBOOK.COM/BUSINESS/NEWS', allowlist)).toBe(true);
    });
  });

  describe('updateLearningConstraints', () => {
    it('increments webReadsUsed for web.read', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 2,
        savesUsed: 1,
      };
      const updated = updateLearningConstraints(constraints, 'web.read');
      expect(updated.webReadsUsed).toBe(3);
      expect(updated.savesUsed).toBe(1);
    });

    it('increments savesUsed for creative.save_learning', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 2,
        savesUsed: 1,
      };
      const updated = updateLearningConstraints(constraints, 'creative.save_learning');
      expect(updated.webReadsUsed).toBe(2);
      expect(updated.savesUsed).toBe(2);
    });

    it('does not modify constraints for other verbs', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 2,
        savesUsed: 1,
      };
      const updated = updateLearningConstraints(constraints, 'web.search');
      expect(updated.webReadsUsed).toBe(2);
      expect(updated.savesUsed).toBe(1);
    });
  });

  describe('checkLearningBudget', () => {
    it('allows web.read when under budget', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 5,
        savesUsed: 3,
      };
      const result = checkLearningBudget(constraints, 'web.read');
      expect(result.allowed).toBe(true);
    });

    it('refuses web.read when budget exhausted', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 6,
        savesUsed: 3,
      };
      const result = checkLearningBudget(constraints, 'web.read');
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('6/6 web.read');
      }
    });

    it('refuses creative.save_learning when budget exhausted', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 3,
        savesUsed: 5,
      };
      const result = checkLearningBudget(constraints, 'creative.save_learning');
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('5/5 creative.save_learning');
      }
    });
  });
});

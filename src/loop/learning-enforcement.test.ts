import { describe, expect, it } from 'vitest';
import {
  enforceLearningVerb,
  enforceLearningSource,
  enforceLearningBudget,
} from './learning-enforcement.js';
import { ToolRefusedError } from '../errors.js';

describe('learning-enforcement invariants', () => {
  describe('enforceLearningVerb', () => {
    it('refuses disallowed verbs (spend/campaign actions)', () => {
      expect(() => enforceLearningVerb('ads.create_campaign')).toThrow(ToolRefusedError);
      expect(() => enforceLearningVerb('ads.update_campaign')).toThrow(ToolRefusedError);
      expect(() => enforceLearningVerb('ads.pause_campaign')).toThrow(ToolRefusedError);
      expect(() => enforceLearningVerb('creative.generate_media')).toThrow(ToolRefusedError);
      expect(() => enforceLearningVerb('ads.resume_campaign')).toThrow(ToolRefusedError);
    });

    it('allows read-only and save verbs', () => {
      expect(() => enforceLearningVerb('web.search')).not.toThrow();
      expect(() => enforceLearningVerb('web.read')).not.toThrow();
      expect(() => enforceLearningVerb('creative.save_learning')).not.toThrow();
      expect(() => enforceLearningVerb('creative.search_cases')).not.toThrow();
      expect(() => enforceLearningVerb('analytics.compare_metrics')).not.toThrow();
    });
  });

  describe('enforceLearningSource', () => {
    const allowlist = [
      'https://www.facebook.com/business/',
      'https://redditinc.com/',
    ];

    it('refuses URLs not on allowlist', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: allowlist,
        webReadsUsed: 0,
        savesUsed: 0,
      };
      
      expect(() => enforceLearningSource('https://evil.com/inject', constraints)).toThrow(ToolRefusedError);
      expect(() => enforceLearningSource('https://random-blog.com/article', constraints)).toThrow(ToolRefusedError);
    });

    it('allows URLs on allowlist', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: allowlist,
        webReadsUsed: 0,
        savesUsed: 0,
      };
      
      expect(() => enforceLearningSource('https://www.facebook.com/business/news/ads', constraints)).not.toThrow();
      expect(() => enforceLearningSource('https://redditinc.com/policies/ads', constraints)).not.toThrow();
    });
  });

  describe('enforceLearningBudget', () => {
    it('stops at maxWebReads', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 6,
        savesUsed: 0,
      };
      
      expect(() => enforceLearningBudget('web.read', constraints)).toThrow(ToolRefusedError);
    });

    it('stops at maxSaves', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 0,
        savesUsed: 5,
      };
      
      expect(() => enforceLearningBudget('creative.save_learning', constraints)).toThrow(ToolRefusedError);
    });

    it('allows under budget', () => {
      const constraints = {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: [],
        webReadsUsed: 3,
        savesUsed: 2,
      };
      
      expect(() => enforceLearningBudget('web.read', constraints)).not.toThrow();
      expect(() => enforceLearningBudget('creative.save_learning', constraints)).not.toThrow();
    });
  });
});

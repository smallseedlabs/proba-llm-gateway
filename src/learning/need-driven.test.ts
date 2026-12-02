import { describe, expect, it } from 'vitest';
import { deduplicateNeeds, getPendingNeeds } from './needs.js';

describe('need-driven learning invariants', () => {
  describe('needs deduplication', () => {
    it('refuses duplicate topics', () => {
      const existing = [
        { id: 'n1', topic: 'Reddit B2B targeting', why: 'gap', source: 'brain' as const, createdAt: '2024-01-01T00:00:00Z' },
      ];
      
      const dupe = deduplicateNeeds(existing, {
        topic: 'Reddit B2B targeting',
        why: 'another reason',
        source: 'brain' as const,
      });
      
      expect(dupe).toBeNull();
    });

    it('refuses partial match topics', () => {
      const existing = [
        { id: 'n1', topic: 'Meta Reels best practices', why: 'gap', source: 'brain' as const, createdAt: '2024-01-01T00:00:00Z' },
      ];
      
      const partial = deduplicateNeeds(existing, {
        topic: 'Meta Reels',
        why: 'different reason',
        source: 'signal' as const,
      });
      
      expect(partial).toBeNull();
    });

    it('allows non-duplicate topics', () => {
      const existing = [
        { id: 'n1', topic: 'Reddit targeting', why: 'gap', source: 'brain' as const, createdAt: '2024-01-01T00:00:00Z' },
      ];
      
      const unique = deduplicateNeeds(existing, {
        topic: 'Google Ads minimums',
        why: 'gap',
        source: 'brain' as const,
      });
      
      expect(unique).not.toBeNull();
      expect(unique?.topic).toBe('Google Ads minimums');
    });

    it('allows duplicate of resolved need', () => {
      const existing = [
        { 
          id: 'n1', 
          topic: 'Reddit targeting', 
          why: 'gap', 
          source: 'brain' as const, 
          createdAt: '2024-01-01T00:00:00Z',
          resolvedAt: '2024-01-02T00:00:00Z',
          outcome: 'learned' as const,
        },
      ];
      
      const refile = deduplicateNeeds(existing, {
        topic: 'Reddit targeting',
        why: 'new gap',
        source: 'signal' as const,
      });
      
      expect(refile).not.toBeNull();
    });
  });

  describe('getPendingNeeds', () => {
    it('returns only unresolved needs', () => {
      const all = [
        { id: 'n1', topic: 'A', why: 'gap', source: 'brain' as const, createdAt: '2024-01-01T00:00:00Z' },
        { 
          id: 'n2', 
          topic: 'B', 
          why: 'gap', 
          source: 'brain' as const, 
          createdAt: '2024-01-01T00:00:00Z',
          resolvedAt: '2024-01-02T00:00:00Z',
          outcome: 'learned' as const,
        },
        { id: 'n3', topic: 'C', why: 'gap', source: 'signal' as const, createdAt: '2024-01-01T00:00:00Z' },
      ];
      
      const pending = getPendingNeeds(all);
      expect(pending).toHaveLength(2);
      expect(pending.map(n => n.id)).toEqual(['n1', 'n3']);
    });
  });
});

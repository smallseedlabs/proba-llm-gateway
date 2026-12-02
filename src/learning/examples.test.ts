import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('learning-examples.json', () => {
  it('loads the real examples file through the same parser', () => {
    const raw = readFileSync('config/learning-examples.json', 'utf8');
    const examples = JSON.parse(raw);
    
    expect(examples).toBeDefined();
    expect(examples.version).toBe('0.1.0');
    expect(Array.isArray(examples.examples)).toBe(true);
    expect(examples.examples.length).toBeGreaterThan(0);
    expect(Array.isArray(examples.guidingPrinciples)).toBe(true);
    expect(examples.guidingPrinciples.length).toBeGreaterThan(0);
    
    // Validate structure of first example
    const first = examples.examples[0];
    expect(first).toBeDefined();
    expect(typeof first.id).toBe('string');
    expect(typeof first.scenario).toBe('string');
    expect(typeof first.noticed).toBe('string');
    expect(typeof first.whyItMatters).toBe('string');
  });
});

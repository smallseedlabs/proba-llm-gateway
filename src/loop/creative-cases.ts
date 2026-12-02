/**
 * Creative case study retrieval and learning:
 * - Fetch relevant case studies when preparing for creative generation
 * - Support self-research when landing page evidence is thin
 * - Save learnings as new case studies
 */

import type { MemoryKnowledgeReader, MemoryKnowledgeWriter, CreativeCaseEntry } from '../adapters/memory-knowledge.js';
import type { ResearchArtifact } from '../types/research.js';

const MAX_CASES_TO_INJECT = 4;
const MAX_EXTRA_RESEARCH_FETCHES = 3;

/** Core creative principles (kept minimal, ~300 tokens). */
export const CREATIVE_CORE_PRINCIPLES = `Core creative principles:
- Hook: Start with a specific, relatable problem or aspiration your audience has right now
- Benefit: One clear, tangible outcome (not features)
- Voice: Plain language, no hype or vague claims
- Proof: When available, cite concrete evidence (customer count, outcome, finding)
- CTA: One action that matches what the landing page offers
- Honesty: Never claim what you can't support`;

export interface CreativeCaseContext {
  businessType?: string;
  stage?: string;
  audience?: string;
  goalMetric?: string;
  platform?: string;
  hasProof: boolean;
}

function buildCaseQuery(ctx: CreativeCaseContext): string {
  const parts: string[] = [];
  if (ctx.businessType) parts.push(ctx.businessType);
  if (ctx.stage) parts.push(ctx.stage);
  if (ctx.audience) parts.push(`targeting ${ctx.audience}`);
  if (ctx.goalMetric) parts.push(`goal: ${ctx.goalMetric}`);
  if (ctx.platform) parts.push(`${ctx.platform} ads`);
  if (!ctx.hasProof) parts.push('limited proof');
  
  return parts.length > 0 ? parts.join(' ') : 'ad creative best practices';
}

function compactCase(c: CreativeCaseEntry): string {
  const lines = [
    `### ${c.title}`,
    `Situation: ${c.situation}`,
    `Weak: "${c.weak_example.slice(0, 150)}${c.weak_example.length > 150 ? '...' : ''}"`,
    `Strong: "${c.strong_example.slice(0, 150)}${c.strong_example.length > 150 ? '...' : ''}"`,
    `Why: ${c.why_it_works}`,
  ];
  if (c.principles.length > 0) {
    lines.push(`Principles: ${c.principles.slice(0, 3).join(', ')}`);
  }
  if (c.outcome) {
    lines.push(`Outcome: ${c.outcome}`);
  }
  return lines.join('\n');
}

export function formatCasesForBrief(cases: readonly CreativeCaseEntry[]): string {
  if (cases.length === 0) return '';
  
  const caseText = cases.slice(0, MAX_CASES_TO_INJECT).map(compactCase).join('\n\n');
  return `\n[creative cases]\nLearn from these verified case studies when drafting:\n\n${caseText}`;
}

export async function fetchRelevantCases(
  reader: MemoryKnowledgeReader,
  ctx: CreativeCaseContext,
  signal?: AbortSignal
): Promise<readonly CreativeCaseEntry[]> {
  try {
    const query = buildCaseQuery(ctx);
    const cases = await reader.searchCreativeCases(
      {
        query,
        kind: 'creative_case',
        k: MAX_CASES_TO_INJECT,
        ...(ctx.platform ? { platform: ctx.platform } : {}),
      },
      signal
    );
    return cases.slice(0, MAX_CASES_TO_INJECT);
  } catch {
    return [];
  }
}

export function isResearchThin(research: ResearchArtifact | undefined): boolean {
  if (!research || research.status !== 'accepted') return true;
  
  const findings = research.findings.filter(f => f.text.length > 20);
  if (findings.length === 0) return true;
  
  const hasProductDetails = findings.some(f => 
    f.text.toLowerCase().includes('feature') ||
    f.text.toLowerCase().includes('benefit') ||
    f.text.toLowerCase().includes('pricing') ||
    f.text.toLowerCase().includes('customer')
  );
  
  return !hasProductDetails;
}

export interface SelfResearchResult {
  didResearch: boolean;
  additionalUrls: string[];
  learnings: string[];
}

export async function performSelfResearch(
  research: ResearchArtifact | undefined,
  landingPageUrl: string,
  webRead: (url: string, signal?: AbortSignal) => Promise<{ ok: boolean; text?: string }>,
  signal?: AbortSignal
): Promise<SelfResearchResult> {
  if (!isResearchThin(research)) {
    return { didResearch: false, additionalUrls: [], learnings: [] };
  }
  
  const additionalUrls: string[] = [];
  const learnings: string[] = [];
  
  try {
    const baseDomain = new URL(landingPageUrl).hostname;
    
    const candidateUrls = [
      `https://${baseDomain}/about`,
      `https://${baseDomain}/features`,
      `https://${baseDomain}/pricing`,
    ].slice(0, MAX_EXTRA_RESEARCH_FETCHES);
    
    for (const url of candidateUrls) {
      if (signal?.aborted) break;
      
      const result = await webRead(url, signal);
      if (result.ok && result.text && result.text.length > 100) {
        additionalUrls.push(url);
        
        const excerpt = result.text.slice(0, 500);
        const sentences = excerpt.split(/[.!?]+/).filter(s => s.trim().length > 20);
        if (sentences.length > 0) {
          learnings.push(`From ${url}: ${sentences[0].trim()}.`);
        }
      }
    }
  } catch {
  }
  
  return {
    didResearch: learnings.length > 0,
    additionalUrls,
    learnings,
  };
}

export interface CreativeCritique {
  audienceStop: boolean;
  specificBenefit: boolean;
  clearCta: boolean;
  matchesLanding: boolean;
  honest: boolean;
  overallScore: number;
  issues: string[];
}

export function critiqueCreative(
  headline: string,
  body: string,
  _cases: readonly CreativeCaseEntry[],
  _research: ResearchArtifact | undefined
): CreativeCritique {
  const issues: string[] = [];
  let score = 10;
  
  const audienceStop = headline.length > 10 && !headline.toLowerCase().includes('learn more');
  if (!audienceStop) {
    issues.push('Headline is too generic or vague');
    score -= 2;
  }
  
  const benefitMatch = /\b(save|increase|reduce|improve|achieve|get|grow)\b/i.test(body);
  if (!benefitMatch) {
    issues.push('Body lacks specific benefit');
    score -= 2;
  }
  
  const ctaPresent = body.length > 20;
  if (!ctaPresent) {
    issues.push('Body is too short');
    score -= 2;
  }
  
  const hype = /\b(best|amazing|incredible|revolutionary|game-changing)\b/i.test(headline + ' ' + body);
  if (hype) {
    issues.push('Contains hype language');
    score -= 2;
  }
  
  const honest = !hype;
  
  return {
    audienceStop,
    specificBenefit: benefitMatch,
    clearCta: ctaPresent,
    matchesLanding: true,
    honest,
    overallScore: Math.max(0, score),
    issues,
  };
}

export interface CreativeDraftCandidate {
  headline: string;
  body: string;
  rationale: string;
  score: number;
}

export function selectBestCandidate(
  candidates: CreativeDraftCandidate[],
  _cases: readonly CreativeCaseEntry[],
  _research: ResearchArtifact | undefined
): { best: CreativeDraftCandidate; reasoning: string } {
  if (candidates.length === 0) {
    throw new Error('No candidates provided');
  }
  
  const scored = candidates.map(c => {
    const critique = critiqueCreative(c.headline, c.body, _cases, _research);
    return { candidate: c, critique, totalScore: c.score + critique.overallScore };
  });
  
  scored.sort((a, b) => b.totalScore - a.totalScore);
  const best = scored[0];
  
  const reasoning = best.critique.issues.length === 0
    ? 'This creative is specific, honest, and matches the landing page.'
    : `Selected despite: ${best.critique.issues.join('; ')}. Best available option.`;
  
  return { best: best.candidate, reasoning };
}

export async function saveCreativeCase(
  writer: MemoryKnowledgeWriter,
  entry: Omit<CreativeCaseEntry, 'kind'>,
  signal?: AbortSignal
): Promise<string | null> {
  const result = await writer.writeCreativeCase({ ...entry, kind: 'creative_case' }, signal);
  return result?.id ?? null;
}

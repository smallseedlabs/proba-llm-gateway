/**
 * Autonomous learning run flow. The Brain supervises its own learning,
 * guided by training examples (not hardcoded rules). Code enforces only
 * safety constraints: budgets, allowed verbs, source allowlist, no spend.
 */

import type { LearningExamples } from '../learning/scheduler.js';
import type { LearningNeed } from '../learning/needs.js';

export const LEARNING_ALLOWED_VERBS = [
  // Read-only verbs
  'web.search',
  'web.read',
  'analytics.compare_metrics',
  'creative.search_cases',
  'creative.list_assets',
  'ads.platform_minimums',
  'fx.rate',
  // Save verbs
  'creative.save_learning',
  // Resolve pending needs during a learning run
  'brain.resolve_learning_need',
] as const;

export interface LearningRunConstraints {
  maxWebReads: number;
  maxSaves: number;
  maxCostUsd: number;
  allowedSourcePrefixes: readonly string[];
  webReadsUsed: number;
  savesUsed: number;
}

function formatPendingNeeds(needs: readonly LearningNeed[]): string {
  if (needs.length === 0) {
    return '## Pending Needs\n\nNone — this is a general sweep. Explore analytics, platform updates, and competitor moves within budget.';
  }
  const lines = needs.map((n, i) => {
    const bits = [
      `${i + 1}. **${n.topic}** (id: \`${n.id}\`, source: ${n.source})`,
      `   Why: ${n.why}`,
    ];
    if (n.evidence) bits.push(`   Evidence: ${n.evidence}`);
    if (n.platform) bits.push(`   Platform: ${n.platform}`);
    return bits.join('\n');
  });
  return `## Pending Needs\n\nResearch, resolve (\`brain.resolve_learning_need\`), or dismiss each:\n\n${lines.join('\n\n')}`;
}

export function formatLearningBrief(
  examples: LearningExamples | undefined,
  constraints: LearningRunConstraints,
  needs: readonly LearningNeed[] = []
): string {
  const needsSection = formatPendingNeeds(needs);
  if (!examples) {
    return `# Autonomous Learning Run

You are conducting an autonomous learning run, but the training examples could not be loaded.
Proceeding conservatively with safety constraints only.

## Safety Constraints
- Max web.read calls: ${constraints.maxWebReads}
- Max creative.save_learning calls: ${constraints.maxSaves}
- Max cost: $${constraints.maxCostUsd.toFixed(2)} USD
- Allowed URL prefixes: ${constraints.allowedSourcePrefixes.join(', ')}
- Allowed verbs: ${LEARNING_ALLOWED_VERBS.join(', ')}

${needsSection}

## Task
Decide what to learn from pending needs and, within budget: (a) recent campaign analytics, (b) platform news/updates from allowed sources, (c) competitor moves if recorded.
Only save verified, actionable lessons. Skip speculation and unverified claims.`;
  }

  const examplesText = examples.examples
    .map((ex, i) => {
      if (typeof ex !== 'object' || ex === null) return '';
      const example = ex as Record<string, unknown>;
      const id = example.id || `example-${i + 1}`;
      const scenario = example.scenario || 'Unknown scenario';
      const noticed = example.noticed || '';
      const whyItMatters = example.whyItMatters || '';
      const reasoning = example.reasoning || '';
      const decision = example.decision;
      
      let lessonText = '';
      if (decision === 'skip_save') {
        lessonText = `\n**Decision:** SKIP (${reasoning})`;
      } else if (example.lessonSaved && typeof example.lessonSaved === 'object') {
        const saved = example.lessonSaved as Record<string, unknown>;
        const args = saved.args && typeof saved.args === 'object' ? saved.args as Record<string, unknown> : {};
        lessonText = `
**Lesson Saved:**
\`\`\`json
{
  "tool": "${saved.tool || 'creative.save_learning'}",
  "args": {
    "title": "${args.title || ''}",
    "lesson": "${(args.lesson as string || '').slice(0, 150)}...",
    "source": "${args.source || ''}",
    "platform": "${args.platform || 'N/A'}"
  }
}
\`\`\`
**Reasoning:** ${reasoning}`;
      }

      return `### ${id}: ${scenario}

**What was noticed:** ${noticed}

**Why it matters:** ${whyItMatters}
${lessonText}

---`;
    })
    .filter((s) => s.length > 0)
    .join('\n\n');

  const principlesText = examples.guidingPrinciples
    .map((p) => `- ${p}`)
    .join('\n');

  return `# Autonomous Learning Run

You are conducting an autonomous learning run. Your goal is to identify and save valuable lessons that will improve future campaigns.

**You decide:** what to read, what matters, and what to save. These examples show **HOW** to learn, not **WHAT** to learn.

## Training Examples

${examples.description}

${examplesText}

## Guiding Principles

${principlesText}

## Safety Constraints (Enforced by Code)

- **Max web.read calls:** ${constraints.maxWebReads} (used: ${constraints.webReadsUsed})
- **Max creative.save_learning calls:** ${constraints.maxSaves} (used: ${constraints.savesUsed})
- **Max cost:** $${constraints.maxCostUsd.toFixed(2)} USD
- **Allowed URL prefixes:** ${constraints.allowedSourcePrefixes.slice(0, 3).join(', ')}${constraints.allowedSourcePrefixes.length > 3 ? `, and ${constraints.allowedSourcePrefixes.length - 3} more` : ''}
- **Allowed verbs:** ${LEARNING_ALLOWED_VERBS.join(', ')}
- **Prohibited:** No campaign creation, no spend actions, no user messaging

${needsSection}

## Your Task

Prioritize pending needs above. For each, research within budget then call \`brain.resolve_learning_need\` with outcome learned or dismissed.

Also consider these source types when relevant:

1. **Platform analytics:** Read recent campaign performance (analytics.compare_metrics). Distill what worked or didn't into creative_case with source 'campaign_result'. Skip if no data.

2. **Ads industry news and platform updates:** Read recent posts from allowed sources (web.search + web.read). Save platform changes and creative lessons as creative_case with source 'research'.

3. **Competitor moves:** If competitor domains or public ad URLs are recorded, read a few and save lessons. Skip if none.

**Remember:** Only save lessons that are verified, actionable, specific, and significant. Skip vague benchmarks, unverified claims, and speculation.

Begin with pending needs when present. Work within your budgets.`;
}

export function checkLearningVerbAllowed(verbName: string): boolean {
  return LEARNING_ALLOWED_VERBS.includes(verbName as typeof LEARNING_ALLOWED_VERBS[number]);
}

export function checkSourceAllowed(url: string, allowedPrefixes: readonly string[]): boolean {
  const normalized = url.trim().toLowerCase();
  return allowedPrefixes.some((prefix) => normalized.startsWith(prefix.trim().toLowerCase()));
}

export function updateLearningConstraints(
  constraints: LearningRunConstraints,
  verbName: string
): LearningRunConstraints {
  if (verbName === 'web.read') {
    return { ...constraints, webReadsUsed: constraints.webReadsUsed + 1 };
  }
  if (verbName === 'creative.save_learning') {
    return { ...constraints, savesUsed: constraints.savesUsed + 1 };
  }
  return constraints;
}

export function checkLearningBudget(
  constraints: LearningRunConstraints,
  verbName: string
): { allowed: true } | { allowed: false; reason: string } {
  if (verbName === 'web.read' && constraints.webReadsUsed >= constraints.maxWebReads) {
    return {
      allowed: false,
      reason: `Learning budget exhausted: ${constraints.webReadsUsed}/${constraints.maxWebReads} web.read calls used`,
    };
  }
  if (verbName === 'creative.save_learning' && constraints.savesUsed >= constraints.maxSaves) {
    return {
      allowed: false,
      reason: `Learning budget exhausted: ${constraints.savesUsed}/${constraints.maxSaves} creative.save_learning calls used`,
    };
  }
  return { allowed: true };
}

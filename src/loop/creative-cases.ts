/**
 * Creative case study retrieval and learning:
 * - Fetch relevant case studies when preparing for creative generation
 * - Support self-research when landing page evidence is thin
 * - Save learnings as new case studies
 */

import type { MemoryKnowledgeReader, MemoryKnowledgeWriter, CreativeCaseEntry } from '../adapters/memory-knowledge.js';

const MAX_CASES_TO_INJECT = 4;
/** Headroom for Ref: case:<id> lines and citation guidance while still fitting 4 compact cases. */
const MAX_TOTAL_CASE_TEXT_CHARS = 2400;

/** Core creative principles (kept minimal, ~300 tokens). */
export const CREATIVE_CORE_PRINCIPLES = `Core creative principles:
- Hook: Start with a specific, relatable problem or aspiration your audience has right now
- Benefit: One clear, tangible outcome (not features)
- Voice: Plain language, no hype or vague claims
- Proof: When available, cite concrete evidence (customer count, outcome, finding)
- CTA: One action that matches what the landing page offers
- Honesty: Never claim what you can't support`;

export interface CreativeCaseContext {
  goalText: string;
  researchFindings: string;
  platform?: string;
  goalMetric?: string;
}

export interface CreativeCaseSituationInput {
  businessType: string;
  stage?: string;
  audience: string;
  goal: string;
  platform: string;
  /** Free-text proof/evidence note (e.g. "customer reviews", "none"). */
  proofAvailable: string;
}

function buildCaseQuery(ctx: CreativeCaseContext): string {
  const parts: string[] = [];
  
  if (ctx.goalText) {
    parts.push(ctx.goalText.slice(0, 200));
  }
  
  if (ctx.researchFindings) {
    parts.push(ctx.researchFindings.slice(0, 300));
  }
  
  if (ctx.platform) {
    parts.push(`${ctx.platform} ads`);
  }
  
  if (ctx.goalMetric) {
    parts.push(`goal: ${ctx.goalMetric}`);
  }
  
  return parts.length > 0 ? parts.join(' ') : 'ad creative best practices';
}

function formatSituation(sit: import('../adapters/memory-knowledge.js').CreativeCaseSituation): string {
  const parts = [sit.businessType];
  if (sit.stage) parts.push(sit.stage);
  parts.push(`targeting ${sit.audience}`);
  parts.push(`goal: ${sit.goal}`);
  parts.push(`${sit.platform} ads`);
  parts.push(`proof: ${sit.proofAvailable}`);
  if (/^none\b/i.test(sit.proofAvailable)) parts.push('limited proof');
  return parts.join(', ');
}

function compactCase(c: CreativeCaseEntry): string {
  const lines = [
    `### ${c.title}`,
    `Situation: ${formatSituation(c.situation)}`,
  ];
  if (c.id) {
    lines.push(`Ref: case:${c.id}`);
  }
  if (c.weakExample) {
    lines.push(`Weak: "${c.weakExample.slice(0, 150)}${c.weakExample.length > 150 ? '...' : ''}"`);
  }
  const strongLimit = c.strongExample.includes('Targeting:') ? 620 : 150;
  lines.push(`Strong: "${c.strongExample.slice(0, strongLimit)}${c.strongExample.length > strongLimit ? '...' : ''}"`);
  lines.push(`Why: ${c.whyItWorks}`);
  if (c.principles.length > 0) {
    lines.push(`Principles: ${c.principles.slice(0, 3).join(', ')}`);
  }
  if (c.outcome) {
    lines.push(`Outcome: ${c.outcome}`);
  }
  return lines.join('\n');
}

export function formatCasesForBrief(cases: readonly CreativeCaseEntry[]): string {
  if (cases.length === 0) {
    return `\n[creative guidance]\n${CREATIVE_CORE_PRINCIPLES}`;
  }
  
  const header =
    `\n[creative guidance]\n${CREATIVE_CORE_PRINCIPLES}\n\n[creative cases]\n` +
    `Learn from these verified case studies when drafting. ` +
    `Cite a case study as {source:"example", ref:"case:<id>"} when it informs the creative.\n\n`;
  let caseText = '';
  let totalChars = header.length;
  
  for (const c of cases.slice(0, MAX_CASES_TO_INJECT)) {
    const compact = compactCase(c);
    if (totalChars + compact.length + 2 > MAX_TOTAL_CASE_TEXT_CHARS) break;
    caseText += compact + '\n\n';
    totalChars += compact.length + 2;
  }
  
  return header + caseText.trim();
}

const MAX_IMAGE_CASES = 3;

/** Query for ad-image cases: the goal and page pain, framed as a visual-concept search. */
export function imageCaseContext(ctx: CreativeCaseContext): CreativeCaseContext {
  return {
    goalText: `Ad image visual concept that shows the reader's pain or outcome (not a brand-name pun, not generic stock, not a product screenshot): ${ctx.goalText}`.slice(0, 260),
    researchFindings: ctx.researchFindings,
  };
}

/** Image cases keep the whole visual concept / hook tie / format (the generic 150-char clip would cut them off). */
function compactImageCase(c: CreativeCaseEntry): string {
  const lines = [`### ${c.title}`];
  if (c.id) lines.push(`Ref: case:${c.id}`);
  if (c.weakExample) lines.push(`Weak: ${c.weakExample.slice(0, 200)}`);
  lines.push(c.strongExample.slice(0, 520));
  lines.push(`Why: ${c.whyItWorks.slice(0, 220)}`);
  return lines.join('\n');
}

/** Image cases (visual concept, tie to hook, format, anti-patterns) for the visual brief and the critique pass. */
export function formatImageCasesForBrief(cases: readonly CreativeCaseEntry[]): string {
  const picked = cases.filter((c) => c.title.startsWith('Ad image:') || c.principles.includes('ad-image')).slice(0, MAX_IMAGE_CASES);
  if (picked.length === 0) return '';
  let text = '\n\n[image cases]\nWhat good and bad ad images look like (judge your image choice and visual brief against these; cite one as {source:"example", ref:"case:<id>"} when it shaped the image):\n\n';
  for (const c of picked) {
    const compact = compactImageCase(c);
    if (text.length + compact.length > MAX_TOTAL_CASE_TEXT_CHARS) break;
    text += compact + '\n\n';
  }
  return text.trimEnd();
}

/** Verbs whose successful results expose citable creative case ids. */
const CASE_SEARCH_VERBS = new Set(['creative.search_cases', 'creative.search']);

/** Bare id and `case:<id>` forms that plan.evidence may use for a case study. */
export function caseCitationForms(id: string): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('case:')) {
    const bare = trimmed.slice('case:'.length).trim();
    return bare ? [trimmed, bare] : [trimmed];
  }
  return [trimmed, `case:${trimmed}`];
}

function pushCaseId(into: Set<string>, raw: unknown): void {
  if (typeof raw !== 'string' || !raw.trim()) return;
  for (const form of caseCitationForms(raw)) into.add(form);
}

/** Case ids (both bare and case: forms) from brief retrieval stored on the run. */
export function collectCaseIdsFromRetrieval(retrieval: unknown): string[] {
  if (!retrieval || typeof retrieval !== 'object' || Array.isArray(retrieval)) return [];
  const cases = (retrieval as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) return [];
  const ids = new Set<string>();
  for (const c of cases) {
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      pushCaseId(ids, (c as { id?: unknown }).id);
    }
  }
  return [...ids];
}

type CaseSearchToolTurn = {
  verbName: string;
  state: string;
  result?: { ok: true; data: unknown } | { ok: false; code: string; message: string };
};

/** Case ids from successful creative.search_cases / creative.search tool turns on this run. */
export function collectCaseIdsFromToolTurns(toolTurns: readonly CaseSearchToolTurn[]): string[] {
  const ids = new Set<string>();
  for (const turn of toolTurns) {
    if (!CASE_SEARCH_VERBS.has(turn.verbName)) continue;
    if (turn.state !== 'completed') continue;
    const result = turn.result;
    if (!result || !result.ok) continue;
    const data = result.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const cases = (data as { cases?: unknown }).cases;
    if (!Array.isArray(cases)) continue;
    for (const c of cases) {
      if (c && typeof c === 'object' && !Array.isArray(c)) {
        pushCaseId(ids, (c as { id?: unknown }).id);
      }
    }
  }
  return [...ids];
}

/**
 * Example refs plan.evidence may cite: context packet items plus creative case ids
 * seen in this run (brief retrieval and search tool turns). Includes both bare and
 * `case:<id>` forms for cases. Rebuilt at validation time (and on resume) from the
 * run record so mid-loop search_cases results are allowlisted.
 */
export function exampleAllowlistForRun(
  record: { toolTurns: readonly CaseSearchToolTurn[]; domainState: Record<string, unknown> },
  contextRefs: readonly string[] = []
): string[] {
  const storedContext = record.domainState.contextExampleIds;
  const fromDomain =
    Array.isArray(storedContext) ? storedContext.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) : [];
  const packetRefs = contextRefs.length > 0 ? contextRefs : fromDomain;
  const caseForms = [
    ...collectCaseIdsFromRetrieval(record.domainState.retrieval),
    ...collectCaseIdsFromToolTurns(record.toolTurns),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ref of [...packetRefs, ...caseForms]) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

/** Merge retrieved case ids into domainState.retrieval for resume / later validation. */
export function rememberRetrievedCases(
  domainState: Record<string, unknown>,
  cases: readonly { id?: string }[]
): void {
  const existing = collectCaseIdsFromRetrieval(domainState.retrieval)
    .filter((id) => !id.startsWith('case:'))
    .map((id) => ({ id }));
  const byId = new Map(existing.map((c) => [c.id, c]));
  for (const c of cases) {
    if (typeof c.id === 'string' && c.id.trim()) byId.set(c.id.trim(), { id: c.id.trim() });
  }
  domainState.retrieval = { cases: [...byId.values()] };
}

export interface CaseRetrievalResult {
  cases: readonly CreativeCaseEntry[];
  /** True when memory was queried (or attempted). */
  ran: boolean;
  /** Present when retrieval failed; planning continues with empty cases. */
  error?: string;
}

export async function fetchRelevantCases(
  reader: MemoryKnowledgeReader,
  ctx: CreativeCaseContext,
  signal?: AbortSignal,
  logger?: { warn: (obj: Record<string, unknown>, msg?: string) => void }
): Promise<CaseRetrievalResult> {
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
    return { cases: cases.slice(0, MAX_CASES_TO_INJECT), ran: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger?.warn({ component: 'creative-cases', reason }, 'creative case retrieval failed; planning continues');
    return { cases: [], ran: true, error: reason };
  }
}


export async function searchCreativeCases(
  reader: MemoryKnowledgeReader,
  query: { query: string; kind: 'creative_case'; k?: number; platform?: string },
  signal?: AbortSignal
): Promise<readonly CreativeCaseEntry[]> {
  return reader.searchCreativeCases(query, signal);
}

export async function saveCreativeCase(
  writer: MemoryKnowledgeWriter,
  entry: Omit<CreativeCaseEntry, 'kind'>,
  signal?: AbortSignal
): Promise<string | null> {
  const result = await writer.writeCreativeCase({ ...entry, kind: 'creative_case' }, signal);
  return result?.id ?? null;
}

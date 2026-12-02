/**
 * Best-effort write-back client for memory-api platform knowledge (`PUT /v1/knowledge/platforms`).
 * Failures are swallowed cleanly so an unavailable or unconfigured memory-api never breaks a run.
 */

export type PlatformKnowledgeObjective = 'LINK_CLICKS' | 'IMPRESSIONS' | 'OFFSITE_CONVERSIONS';

export interface PlatformMinimumKnowledgeEntry {
  platform: string;
  currency: string;
  minDailyBudget: number;
  objective?: PlatformKnowledgeObjective;
  source: 'platform_api' | 'research' | 'platform_error';
  sourceRef?: string;
  quote?: string;
  asOf?: string;
  observedAt?: string;
  ttlSeconds: number;
  workspaceId?: string;
}

export interface CachedPlatformKnowledge {
  platform: string;
  currency: string;
  minDailyBudget: number;
  objective?: PlatformKnowledgeObjective;
  source: 'platform_api' | 'research' | 'platform_error';
  asOf?: string;
  observedAt?: string;
}

export interface CreativeCaseEntry {
  id?: string;
  kind: 'creative_case';
  title: string;
  situation: string;
  weak_example: string;
  strong_example: string;
  why_it_works: string;
  principles: readonly string[];
  outcome?: string;
  source: 'research' | 'campaign_result';
  source_ref?: string;
  score?: number;
}

export interface CreativeCaseSearchQuery {
  query: string;
  kind: 'creative_case';
  k?: number;
  platform?: string;
}

export interface MemoryKnowledgeReader {
  readPlatformMinimums(workspaceId: string, platforms: readonly string[], signal?: AbortSignal): Promise<readonly CachedPlatformKnowledge[]>;
  searchCreativeCases(query: CreativeCaseSearchQuery, signal?: AbortSignal): Promise<readonly CreativeCaseEntry[]>;
}

export interface MemoryKnowledgeWriter {
  writePlatformMinimums(entries: readonly PlatformMinimumKnowledgeEntry[], signal?: AbortSignal): Promise<void>;
  writeCreativeCase(entry: CreativeCaseEntry, signal?: AbortSignal): Promise<{ id: string } | null>;
}

export interface HttpMemoryKnowledgeWriterOptions {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const MAX_CASE_TEXT_TOKENS = 300;

function truncateCaseText(text: string, maxChars: number = MAX_CASE_TEXT_TOKENS * 4): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '...';
}

export class HttpMemoryKnowledgeClient implements MemoryKnowledgeReader, MemoryKnowledgeWriter {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpMemoryKnowledgeWriterOptions) {
    let base = opts.baseUrl.trim();
    while (base.endsWith('/')) base = base.slice(0, -1);
    this.baseUrl = base;
    this.token = (opts.token ?? '').trim();
    this.timeoutMs = opts.timeoutMs ?? 5_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async readPlatformMinimums(workspaceId: string, platforms: readonly string[], signal?: AbortSignal): Promise<readonly CachedPlatformKnowledge[]> {
    if (!this.baseUrl || platforms.length === 0) return [];
    
    const results: CachedPlatformKnowledge[] = [];
    
    // Query each platform separately since the API filters by platform
    await Promise.allSettled(
      platforms.map(async (platform) => {
        try {
          const params = new URLSearchParams({ platform, workspaceId });
          const url = `${this.baseUrl}/v1/knowledge/platforms?${params}`;
          const headers: Record<string, string> = { 'Accept': 'application/json' };
          if (this.token) {
            headers.Authorization = `Bearer ${this.token}`;
          }
          
          const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
          const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
          const res = await this.fetchImpl(url, {
            method: 'GET',
            headers,
            signal: reqSignal,
          });
          
          if (res.ok) {
            const data = await res.json() as { entries?: unknown[] };
            if (data && Array.isArray(data.entries)) {
              for (const entry of data.entries) {
                if (entry && typeof entry === 'object' && entry !== null) {
                  const e = entry as Record<string, unknown>;
                  if (
                    typeof e.platform === 'string' &&
                    typeof e.minDailyBudget === 'number' &&
                    typeof e.currency === 'string'
                  ) {
                    results.push({
                      platform: e.platform,
                      currency: e.currency,
                      minDailyBudget: e.minDailyBudget,
                      objective: typeof e.objective === 'string' ? e.objective as PlatformKnowledgeObjective : undefined,
                      source: (e.source === 'platform_api' || e.source === 'research' || e.source === 'platform_error') ? e.source : 'platform_api',
                      asOf: typeof e.asOf === 'string' ? e.asOf : undefined,
                      observedAt: typeof e.observedAt === 'string' ? e.observedAt : undefined,
                    });
                  }
                }
              }
            }
          }
        } catch {
          // Best-effort: skip platforms that fail to load
        }
      })
    );
    
    return results;
  }

  async writePlatformMinimums(entries: readonly PlatformMinimumKnowledgeEntry[], signal?: AbortSignal): Promise<void> {
    if (!this.baseUrl || entries.length === 0) return;
    const url = `${this.baseUrl}/v1/knowledge/platforms`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    await Promise.allSettled(
      entries.map(async (entry) => {
        try {
          const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
          const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
          const res = await this.fetchImpl(url, {
            method: 'PUT',
            headers,
            body: JSON.stringify(entry),
            signal: reqSignal,
          });
          await res.text().catch(() => {});
        } catch {
          // Best-effort: never throw if memory-api is down, timed out, or aborted.
        }
      })
    );
  }

  async searchCreativeCases(query: CreativeCaseSearchQuery, signal?: AbortSignal): Promise<readonly CreativeCaseEntry[]> {
    if (!this.baseUrl) return [];

    try {
      const url = `${this.baseUrl}/v1/knowledge/cases/search`;
      const headers: Record<string, string> = { 
        'Content-Type': 'application/json',
        'Accept': 'application/json' 
      };
      if (this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      }

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(query),
        signal: reqSignal,
      });

      if (!res.ok) return [];

      const data = await res.json() as { cases?: unknown[] };
      if (!data || !Array.isArray(data.cases)) return [];

      const results: CreativeCaseEntry[] = [];
      for (const entry of data.cases) {
        if (entry && typeof entry === 'object' && entry !== null) {
          const e = entry as Record<string, unknown>;
          if (
            typeof e.title === 'string' &&
            typeof e.situation === 'string' &&
            typeof e.weak_example === 'string' &&
            typeof e.strong_example === 'string' &&
            typeof e.why_it_works === 'string' &&
            Array.isArray(e.principles) &&
            (e.source === 'research' || e.source === 'campaign_result')
          ) {
            results.push({
              id: typeof e.id === 'string' ? e.id : undefined,
              kind: 'creative_case',
              title: e.title,
              situation: truncateCaseText(e.situation),
              weak_example: truncateCaseText(e.weak_example),
              strong_example: truncateCaseText(e.strong_example),
              why_it_works: truncateCaseText(e.why_it_works),
              principles: e.principles.filter((p): p is string => typeof p === 'string'),
              outcome: typeof e.outcome === 'string' ? truncateCaseText(e.outcome) : undefined,
              source: e.source as 'research' | 'campaign_result',
              source_ref: typeof e.source_ref === 'string' ? e.source_ref : undefined,
              score: typeof e.score === 'number' ? e.score : undefined,
            });
          }
        }
      }
      return results;
    } catch {
      return [];
    }
  }

  async writeCreativeCase(entry: CreativeCaseEntry, signal?: AbortSignal): Promise<{ id: string } | null> {
    if (!this.baseUrl) return null;

    try {
      const url = `${this.baseUrl}/v1/knowledge/cases`;
      const headers: Record<string, string> = { 
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      };
      if (this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      }

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(entry),
        signal: reqSignal,
      });

      if (!res.ok) return null;

      const data = await res.json() as { id?: string };
      return data && typeof data.id === 'string' ? { id: data.id } : null;
    } catch {
      return null;
    }
  }
}

// Legacy export for backward compatibility
export class HttpMemoryKnowledgeWriter extends HttpMemoryKnowledgeClient {}

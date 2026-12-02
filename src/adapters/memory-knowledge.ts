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

export interface MemoryKnowledgeReader {
  readPlatformMinimums(workspaceId: string, platforms: readonly string[], signal?: AbortSignal): Promise<readonly CachedPlatformKnowledge[]>;
}

export interface MemoryKnowledgeWriter {
  writePlatformMinimums(entries: readonly PlatformMinimumKnowledgeEntry[], signal?: AbortSignal): Promise<void>;
}

export interface HttpMemoryKnowledgeWriterOptions {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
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
}

// Legacy export for backward compatibility
export class HttpMemoryKnowledgeWriter extends HttpMemoryKnowledgeClient {}

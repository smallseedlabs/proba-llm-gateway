/**
 * Memory-api knowledge client: platform minimums + creative case search/write.
 * Production authenticates with short-lived EdDSA service JWTs (tokenSigner).
 * MEMORY_API_TOKEN remains for non-production only.
 * Failures are logged and swallowed so an unavailable memory-api never breaks a run.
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

export interface CreativeCaseSituation {
  businessType: string;
  stage: string | null;
  audience: string;
  goal: string;
  platform: string;
  proofAvailable: boolean;
}

export interface CreativeCaseEntry {
  id?: string;
  kind: 'creative_case';
  title: string;
  situation: CreativeCaseSituation;
  weakExample: string | null;
  strongExample: string;
  whyItWorks: string;
  principles: readonly string[];
  outcome?: string;
  source: 'seed' | 'research' | 'campaign_result';
  sourceRef: string | null;
  score?: number;
  createdAt?: string;
  updatedAt?: string;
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

export interface MemoryServiceTokenSigner {
  readonly kid: string;
  mint(now?: Date): Promise<string>;
}

export interface MemoryKnowledgeLogger {
  warn: (obj: Record<string, unknown> | string, msg?: string) => void;
}

export interface HttpMemoryKnowledgeWriterOptions {
  baseUrl: string;
  /** Static token (non-production only). Production uses tokenSigner. */
  token?: string;
  /** EdDSA service token signer (production). Mints short-lived tokens per request. */
  tokenSigner?: MemoryServiceTokenSigner;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: MemoryKnowledgeLogger;
}

const MAX_CASE_TEXT_TOKENS = 300;

function truncateCaseText(text: string, maxChars: number = MAX_CASE_TEXT_TOKENS * 4): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '...';
}

export class HttpMemoryKnowledgeClient implements MemoryKnowledgeReader, MemoryKnowledgeWriter {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly tokenSigner?: MemoryServiceTokenSigner;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: MemoryKnowledgeLogger;

  constructor(opts: HttpMemoryKnowledgeWriterOptions) {
    let base = opts.baseUrl.trim();
    while (base.endsWith('/')) base = base.slice(0, -1);
    this.baseUrl = base;
    this.token = (opts.token ?? '').trim();
    this.tokenSigner = opts.tokenSigner;
    this.timeoutMs = opts.timeoutMs ?? 5_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.logger = opts.logger;
  }

  private async authorizationHeader(): Promise<Record<string, string>> {
    if (this.tokenSigner) {
      const token = await this.tokenSigner.mint();
      return { Authorization: `Bearer ${token}` };
    }
    if (this.token) {
      return { Authorization: `Bearer ${this.token}` };
    }
    return {};
  }

  private warn(msg: string, details: Record<string, unknown> = {}): void {
    if (!this.logger) return;
    this.logger.warn({ component: 'memory-knowledge', ...details }, msg);
  }

  async readPlatformMinimums(workspaceId: string, platforms: readonly string[], signal?: AbortSignal): Promise<readonly CachedPlatformKnowledge[]> {
    if (!this.baseUrl || platforms.length === 0) return [];

    const results: CachedPlatformKnowledge[] = [];

    await Promise.allSettled(
      platforms.map(async (platform) => {
        try {
          const params = new URLSearchParams({ platform, workspaceId });
          const url = `${this.baseUrl}/v1/knowledge/platforms?${params}`;
          const headers: Record<string, string> = {
            Accept: 'application/json',
            ...(await this.authorizationHeader()),
          };

          const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
          const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
          const res = await this.fetchImpl(url, {
            method: 'GET',
            headers,
            signal: reqSignal,
          });

          if (!res.ok) {
            this.warn('memory-api platform minimums read failed', { status: res.status, reason: res.statusText, platform });
            return;
          }

          const data = (await res.json()) as { entries?: unknown[] };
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
                    objective: typeof e.objective === 'string' ? (e.objective as PlatformKnowledgeObjective) : undefined,
                    source:
                      e.source === 'platform_api' || e.source === 'research' || e.source === 'platform_error'
                        ? e.source
                        : 'platform_api',
                    asOf: typeof e.asOf === 'string' ? e.asOf : undefined,
                    observedAt: typeof e.observedAt === 'string' ? e.observedAt : undefined,
                  });
                }
              }
            }
          }
        } catch (err) {
          this.warn('memory-api platform minimums read error', {
            platform,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      })
    );

    return results;
  }

  async writePlatformMinimums(entries: readonly PlatformMinimumKnowledgeEntry[], signal?: AbortSignal): Promise<void> {
    if (!this.baseUrl || entries.length === 0) return;
    const url = `${this.baseUrl}/v1/knowledge/platforms`;

    await Promise.allSettled(
      entries.map(async (entry) => {
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(await this.authorizationHeader()),
          };

          const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
          const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
          const res = await this.fetchImpl(url, {
            method: 'PUT',
            headers,
            body: JSON.stringify(entry),
            signal: reqSignal,
          });

          if (!res.ok) {
            this.warn('memory-api platform minimums write failed', {
              status: res.status,
              reason: res.statusText,
              platform: entry.platform,
            });
          }
          await res.text().catch(() => {});
        } catch (err) {
          this.warn('memory-api platform minimums write error', {
            platform: entry.platform,
            reason: err instanceof Error ? err.message : String(err),
          });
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
        Accept: 'application/json',
        ...(await this.authorizationHeader()),
      };

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      const body: Record<string, unknown> = {
        query: query.query,
        kind: query.kind,
      };
      if (query.k !== undefined) body.k = query.k;
      if (query.platform !== undefined) body.platform = query.platform;

      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: reqSignal,
      });

      if (!res.ok) {
        this.warn('memory-api creative case search failed', { status: res.status, reason: res.statusText });
        return [];
      }

      const data = (await res.json()) as { cases?: unknown[] };
      if (!data || !Array.isArray(data.cases)) return [];

      const results: CreativeCaseEntry[] = [];
      for (const item of data.cases) {
        if (item && typeof item === 'object' && item !== null) {
          const wrapper = item as Record<string, unknown>;
          const c = wrapper.case;
          if (!c || typeof c !== 'object' || c === null) continue;

          const e = c as Record<string, unknown>;
          const sit = e.situation;

          if (
            typeof e.title === 'string' &&
            typeof e.strongExample === 'string' &&
            typeof e.whyItWorks === 'string' &&
            Array.isArray(e.principles) &&
            sit &&
            typeof sit === 'object' &&
            sit !== null &&
            (e.source === 'seed' || e.source === 'research' || e.source === 'campaign_result')
          ) {
            const situation = sit as Record<string, unknown>;
            if (
              typeof situation.businessType === 'string' &&
              typeof situation.audience === 'string' &&
              typeof situation.goal === 'string' &&
              typeof situation.platform === 'string' &&
              typeof situation.proofAvailable === 'boolean'
            ) {
              results.push({
                id: typeof e.id === 'string' ? e.id : undefined,
                kind: 'creative_case',
                title: e.title,
                situation: {
                  businessType: situation.businessType,
                  stage: typeof situation.stage === 'string' ? situation.stage : null,
                  audience: situation.audience,
                  goal: situation.goal,
                  platform: situation.platform,
                  proofAvailable: situation.proofAvailable,
                },
                weakExample: typeof e.weakExample === 'string' ? truncateCaseText(e.weakExample) : null,
                strongExample: truncateCaseText(e.strongExample),
                whyItWorks: truncateCaseText(e.whyItWorks),
                principles: e.principles.filter((p): p is string => typeof p === 'string'),
                outcome: typeof e.outcome === 'string' ? truncateCaseText(e.outcome) : undefined,
                source: e.source as 'seed' | 'research' | 'campaign_result',
                sourceRef: typeof e.sourceRef === 'string' ? e.sourceRef : null,
                score: typeof wrapper.score === 'number' ? wrapper.score : undefined,
                createdAt: typeof e.createdAt === 'string' ? e.createdAt : undefined,
                updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : undefined,
              });
            }
          }
        }
      }
      return results;
    } catch (err) {
      this.warn('memory-api creative case search error', {
        reason: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  async writeCreativeCase(entry: CreativeCaseEntry, signal?: AbortSignal): Promise<{ id: string } | null> {
    if (!this.baseUrl) return null;

    try {
      const url = `${this.baseUrl}/v1/knowledge/cases`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(await this.authorizationHeader()),
      };

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      const body: Record<string, unknown> = {
        kind: entry.kind,
        title: entry.title,
        situation: entry.situation,
        strongExample: entry.strongExample,
        whyItWorks: entry.whyItWorks,
        principles: entry.principles.slice(0, 20),
        source: entry.source,
      };

      if (entry.weakExample !== null && entry.weakExample !== undefined) {
        body.weakExample = entry.weakExample;
      }
      if (entry.outcome !== undefined) {
        body.outcome = entry.outcome;
      }
      if (entry.sourceRef !== null && entry.sourceRef !== undefined) {
        body.sourceRef = entry.sourceRef;
      }

      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: reqSignal,
      });

      if (!res.ok) {
        this.warn('memory-api creative case write failed', { status: res.status, reason: res.statusText });
        return null;
      }

      const data = (await res.json()) as { id?: string };
      return data && typeof data.id === 'string' ? { id: data.id } : null;
    } catch (err) {
      this.warn('memory-api creative case write error', {
        reason: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }
}

/** Legacy export for backward compatibility. */
export class HttpMemoryKnowledgeWriter extends HttpMemoryKnowledgeClient {}

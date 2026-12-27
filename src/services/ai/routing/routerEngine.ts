/**
 * Olmera Healthcare - Intelligent LLM API Router Engine
 * 
 * Multi-key load balancing, rate limit (RPM/TPM) enforcement, cost tracking,
 * circuit breaker, and automatic failover.
 */

import {
  LLMKeyConfig, KeyRealtimeMetrics, RouterExecutionRequest,
  RouterExecutionResponse, RouterAuditLogEntry, RouterSystemHealth,
  RoutingStrategy, LLMProvider
} from './types.js';
import { KeySlidingWindow } from './slidingWindow.js';
import { KNOWN_MODEL_BENCHMARKS, calculateTokenCost } from './pricing.js';
import { executeProviderCall, ProviderAPIError } from './providerClients.js';
import { langsmithService } from '../observability/langsmithService.js';

const STORAGE_KEYS_CONFIG = 'olmera_llm_router_keys_v2';
const STORAGE_ROUTER_METRICS = 'olmera_llm_router_metrics_v2';

export class SmartLLMRouter {
  private static instance: SmartLLMRouter;
  private keys: Map<string, LLMKeyConfig> = new Map();
  private metrics: Map<string, KeyRealtimeMetrics> = new Map();
  private windows: Map<string, KeySlidingWindow> = new Map();
  private auditLogs: RouterAuditLogEntry[] = [];
  private activeStrategy: RoutingStrategy = 'priority_weighted';
  private roundRobinIndices: Map<number, number> = new Map(); // priorityTier -> currentIndex

  private constructor() {
    this.validateEnvironmentKeysOnStartup();
    this.initializeDefaultKeys();
    this.loadState();
    this.assertEnabledKeysAvailable();
  }

  /**
   * All provider API keys are managed strictly server-side behind /api/llm.
   * Never read or bundle VITE_* AI provider keys in client code.
   */
  private validateEnvironmentKeysOnStartup(): void {
    // Server proxy handles provider credentials; no client-side API keys needed.
  }

  /**
   * Guarantees the router never proceeds with zero enabled models.
   * Emits a hard, actionable error if no usable API key is configured so that
   * misconfiguration surfaces at startup rather than as a confusing runtime failure.
   */
  private assertEnabledKeysAvailable(): void {
    const enabledCount = Array.from(this.keys.values()).filter(k => k.enabled).length;
    if (enabledCount === 0) {
      const message =
        '[SmartLLMRouter] FATAL: No enabled LLM routes are available. ' +
        'Ensure server-side /api/llm routing or offline test fallback is configured.';
      console.error(message);
      throw new Error(message);
    }
  }

  public static getInstance(): SmartLLMRouter {
    if (!SmartLLMRouter.instance) {
      SmartLLMRouter.instance = new SmartLLMRouter();
    }
    return SmartLLMRouter.instance;
  }

  /**
   * Initializes default server-proxied model routes (no client-side API keys).
   */
  private initializeDefaultKeys(): void {
    const isBrowser = typeof window !== 'undefined';

    const defaultKeys: LLMKeyConfig[] = [
      {
        id: 'nvidia-autogen-42',
        name: 'NVIDIA Build (Autogen-42 via /api/llm)',
        provider: 'nvidia',
        apiKey: 'server-managed-proxy',
        model: 'NVIDIABuild-Autogen-42',
        baseUrl: '/api/llm',
        priority: 1,
        weight: 5,
        rateLimits: {
          rpm: 40,
          tpm: 100000,
          rpd: 5000
        },
        quotas: {
          monthlyBudgetUsd: 100,
          costPer1kPromptTokens: 0.0008,
          costPer1kCompletionTokens: 0.0025
        },
        enabled: isBrowser,
        tags: ['nvidia', 'autogen', 'clinical', 'chat']
      },
      {
        id: 'nvidia-mistral-large',
        name: 'Mistral Large (NVIDIA NIM via /api/llm)',
        provider: 'nvidia',
        apiKey: 'server-managed-proxy',
        model: 'mistralai/mistral-large-4-1t-a52b',
        baseUrl: '/api/llm',
        priority: 1,
        weight: 5,
        rateLimits: {
          rpm: 40,
          tpm: 100000,
          rpd: 5000
        },
        quotas: {
          monthlyBudgetUsd: 100,
          costPer1kPromptTokens: 0.002,
          costPer1kCompletionTokens: 0.006
        },
        enabled: isBrowser,
        tags: ['nvidia', 'mistral', 'clinical', 'chat', 'summary']
      },
      {
        // MedGemma (Google's medical LLM) served through NVIDIA NIM — the core
        // clinical reasoning model for the Olmera AI Doctor Assistant.
        id: 'nvidia-medgemma-27b',
        name: 'MedGemma 27B (NVIDIA NIM via /api/llm)',
        provider: 'nvidia',
        apiKey: 'server-managed-proxy',
        model: 'google/medgemma-27b-text-it',
        baseUrl: '/api/llm',
        priority: 1,
        weight: 6,
        rateLimits: {
          rpm: 40,
          tpm: 100000,
          rpd: 5000
        },
        quotas: {
          monthlyBudgetUsd: 100,
          costPer1kPromptTokens: 0.0015,
          costPer1kCompletionTokens: 0.0045
        },
        enabled: isBrowser,
        tags: ['nvidia', 'nim', 'medgemma', 'clinical', 'chat', 'summary', 'symptom', 'triage', 'medication']
      }
    ];

    defaultKeys.push(this.buildLocalFallback(!isBrowser));

    defaultKeys.forEach(k => {
      this.keys.set(k.id, k);
      this.initializeKeyMetrics(k.id);
    });
  }

  /**
   * Builds the offline local-development fallback key entry.
   * Uses the simulator in providerClients (triggered by the 'DemoLocal' key marker).
   */
  private buildLocalFallback(enabled: boolean): LLMKeyConfig {
    return {
      id: 'local-offline-fallback',
      name: 'Olmera Local Fallback (Offline Simulation)',
      provider: 'custom',
      apiKey: 'DemoLocalOfflineFallback',
      model: 'olmera-local-simulation',
      priority: 3,
      weight: 1,
      rateLimits: { rpm: 600, tpm: 1000000, rpd: 100000 },
      quotas: { monthlyBudgetUsd: 0, costPer1kPromptTokens: 0, costPer1kCompletionTokens: 0 },
      enabled,
      tags: ['local', 'offline', 'development', 'fallback']
    };
  }

  private initializeKeyMetrics(keyId: string): void {
    if (!this.windows.has(keyId)) {
      this.windows.set(keyId, new KeySlidingWindow());
    }
    if (!this.metrics.has(keyId)) {
      this.metrics.set(keyId, {
        keyId,
        status: 'HEALTHY',
        requestsInCurrentMinute: 0,
        tokensInCurrentMinute: 0,
        requestsToday: 0,
        tokensToday: 0,
        totalRequests: 0,
        successfulRequests: 0,
        failedRequests: 0,
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        totalCostUsd: 0,
        consecutiveErrors: 0,
        averageLatencyMs: 0
      });
    }
  }

  private loadState(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;

      const savedKeys = localStorage.getItem(STORAGE_KEYS_CONFIG);
      if (savedKeys) {
        const parsed: LLMKeyConfig[] = JSON.parse(savedKeys);
        parsed.forEach(k => {
          const isOutdated =
            k.apiKey.includes('DemoLocal') ||
            k.apiKey.includes('sk-demo') ||
            k.apiKey.includes('SecondaryKey') ||
            k.apiKey.includes('placeholder') ||
            k.id === 'gemini-flash-primary' ||
            k.id === 'gemini-flash-secondary' ||
            k.id === 'claude-sonnet-backup' ||
            k.id === 'openai-mini-failover';
          if (!isOutdated) {
            this.keys.set(k.id, k);
            this.initializeKeyMetrics(k.id);
          }
        });
      }

      // Register server-proxied model routes (no client-side API keys)
      const isBrowser = typeof window !== 'undefined';

      if (!this.keys.has('nvidia-autogen-42')) {
        this.keys.set('nvidia-autogen-42', {
          id: 'nvidia-autogen-42',
          name: 'NVIDIA Build (Autogen-42 via /api/llm)',
          provider: 'nvidia',
          apiKey: 'server-managed-proxy',
          model: 'NVIDIABuild-Autogen-42',
          baseUrl: '/api/llm',
          priority: 1,
          weight: 5,
          rateLimits: { rpm: 40, tpm: 100000, rpd: 5000 },
          quotas: { monthlyBudgetUsd: 100, costPer1kPromptTokens: 0.0008, costPer1kCompletionTokens: 0.0025 },
          enabled: isBrowser,
          tags: ['nvidia', 'autogen', 'clinical', 'chat']
        });
        this.initializeKeyMetrics('nvidia-autogen-42');
      }

      if (!this.keys.has('nvidia-mistral-large')) {
        this.keys.set('nvidia-mistral-large', {
          id: 'nvidia-mistral-large',
          name: 'Mistral Large (NVIDIA NIM via /api/llm)',
          provider: 'nvidia',
          apiKey: 'server-managed-proxy',
          model: 'mistralai/mistral-large-4-1t-a52b',
          baseUrl: '/api/llm',
          priority: 1,
          weight: 5,
          rateLimits: { rpm: 40, tpm: 100000, rpd: 5000 },
          quotas: { monthlyBudgetUsd: 100, costPer1kPromptTokens: 0.002, costPer1kCompletionTokens: 0.006 },
          enabled: isBrowser,
          tags: ['nvidia', 'mistral', 'clinical', 'chat', 'summary']
        });
        this.initializeKeyMetrics('nvidia-mistral-large');
      }

      if (!this.keys.has('nvidia-medgemma-27b')) {
        this.keys.set('nvidia-medgemma-27b', {
          id: 'nvidia-medgemma-27b',
          name: 'MedGemma 27B (NVIDIA NIM via /api/llm)',
          provider: 'nvidia',
          apiKey: 'server-managed-proxy',
          model: 'google/medgemma-27b-text-it',
          baseUrl: '/api/llm',
          priority: 1,
          weight: 6,
          rateLimits: { rpm: 40, tpm: 100000, rpd: 5000 },
          quotas: { monthlyBudgetUsd: 100, costPer1kPromptTokens: 0.0015, costPer1kCompletionTokens: 0.0045 },
          enabled: isBrowser,
          tags: ['nvidia', 'nim', 'medgemma', 'clinical', 'chat', 'summary', 'symptom', 'triage', 'medication']
        });
        this.initializeKeyMetrics('nvidia-medgemma-27b');
      }

      const fallbackEnabled = !isBrowser;
      const existingFallback = this.keys.get('local-offline-fallback');
      if (existingFallback) {
        existingFallback.enabled = fallbackEnabled;
      } else {
        this.keys.set('local-offline-fallback', this.buildLocalFallback(fallbackEnabled));
      }
      this.initializeKeyMetrics('local-offline-fallback');

      const savedMetrics = localStorage.getItem(STORAGE_ROUTER_METRICS);
      if (savedMetrics) {
        const parsedM: KeyRealtimeMetrics[] = JSON.parse(savedMetrics);
        parsedM.forEach(m => {
          const existing = this.metrics.get(m.keyId);
          if (existing) {
            this.metrics.set(m.keyId, {
              ...existing,
              totalRequests: m.totalRequests || 0,
              successfulRequests: m.successfulRequests || 0,
              failedRequests: m.failedRequests || 0,
              totalPromptTokens: m.totalPromptTokens || 0,
              totalCompletionTokens: m.totalCompletionTokens || 0,
              totalCostUsd: m.totalCostUsd || 0
            });
          }
        });
      }
    } catch (e) {
      console.warn('Could not load LLM router state from localStorage:', e);
    }
  }

  private saveState(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      localStorage.setItem(STORAGE_KEYS_CONFIG, JSON.stringify(Array.from(this.keys.values())));
      localStorage.setItem(STORAGE_ROUTER_METRICS, JSON.stringify(Array.from(this.metrics.values())));
    } catch (e) {
      console.warn('Could not save LLM router state:', e);
    }
  }

  /**
   * Refreshes real-time metrics and evaluations from sliding windows
   */
  private refreshMetrics(): void {
    const now = Date.now();
    for (const [keyId, config] of this.keys.entries()) {
      const window = this.windows.get(keyId);
      const metric = this.metrics.get(keyId);
      if (!window || !metric) continue;

      const rpm = window.getRPM(now);
      const tpm = window.getTPM(now);
      const rpd = window.getDailyRequests(now);
      const tpd = window.getDailyTokens(now);

      metric.requestsInCurrentMinute = rpm;
      metric.tokensInCurrentMinute = tpm;
      metric.requestsToday = rpd;
      metric.tokensToday = tpd;

      // Check Cooldown expiration
      if (metric.cooldownUntil) {
        const cooldownMs = new Date(metric.cooldownUntil).getTime();
        if (now >= cooldownMs) {
          metric.cooldownUntil = undefined;
          if (metric.status === 'RATE_LIMITED') {
            metric.status = 'HEALTHY';
            metric.statusReason = undefined;
          }
        }
      }

      // Check Quota limits
      if (config.quotas.monthlyBudgetUsd && metric.totalCostUsd >= config.quotas.monthlyBudgetUsd) {
        metric.status = 'QUOTA_EXHAUSTED';
        metric.statusReason = `Monthly budget ceiling of $${config.quotas.monthlyBudgetUsd} reached.`;
      } else if (!config.enabled) {
        metric.status = 'DISABLED';
        metric.statusReason = 'Key has been manually disabled by administrator.';
      } else if (metric.status !== 'RATE_LIMITED' && metric.status !== 'DEGRADED') {
        metric.status = 'HEALTHY';
        metric.statusReason = undefined;
      }
    }
  }

  /**
   * Evaluates key eligibility based on real-time limits, budget and health
   */
  public isKeyEligible(key: LLMKeyConfig, metric: KeyRealtimeMetrics, window: KeySlidingWindow): boolean {
    if (!key.enabled || metric.status === 'DISABLED' || metric.status === 'QUOTA_EXHAUSTED') {
      return false;
    }

    // Cooldown check
    if (metric.cooldownUntil && new Date(metric.cooldownUntil).getTime() > Date.now()) {
      return false;
    }

    // RPM check
    if (window.getRPM() >= key.rateLimits.rpm) {
      return false;
    }

    // TPM check
    if (window.getTPM() >= key.rateLimits.tpm) {
      return false;
    }

    // Daily limit check
    if (window.getDailyRequests() >= key.rateLimits.rpd) {
      return false;
    }

    return true;
  }

  /**
   * Core Routing Algorithm: Selects the best key for the incoming request
   */
  public selectKey(
    request: RouterExecutionRequest = { prompt: '' },
    excludedKeyIds: Set<string> = new Set()
  ): { key: LLMKeyConfig; metric: KeyRealtimeMetrics } {
    this.refreshMetrics();

    // 1. Gather all candidates that pass basic constraints
    const candidates: Array<{ key: LLMKeyConfig; metric: KeyRealtimeMetrics; window: KeySlidingWindow }> = [];

    for (const [id, key] of this.keys.entries()) {
      if (excludedKeyIds.has(id)) continue;
      if (request.preferredProvider && key.provider !== request.preferredProvider) continue;
      if (request.preferredModel && key.model !== request.preferredModel) continue;
      if (request.requiredTier && key.priority !== request.requiredTier) continue;

      const metric = this.metrics.get(id);
      const window = this.windows.get(id);
      if (!metric || !window) continue;

      if (this.isKeyEligible(key, metric, window)) {
        candidates.push({ key, metric, window });
      }
    }

    if (candidates.length === 0) {
      // Relax the preferred-model constraint first (e.g. MedGemma unavailable),
      // then the preferred-provider constraint, before failing the request.
      if (request.preferredModel) {
        return this.selectKey({ ...request, preferredModel: undefined }, excludedKeyIds);
      }
      // If no keys in primary tier or requested provider, search without preferred provider constraint
      if (request.preferredProvider) {
        return this.selectKey({ ...request, preferredProvider: undefined }, excludedKeyIds);
      }
      throw new ProviderAPIError('All configured LLM API keys are currently rate-limited, exhausted, or in cooldown.', 429);
    }

    // 2. Partition by Priority Tier (Tier 1 is highest priority, followed by Tier 2, etc.)
    candidates.sort((a, b) => a.key.priority - b.key.priority);
    const topPriority = candidates[0].key.priority;
    const tierCandidates = candidates.filter(c => c.key.priority === topPriority);

    // 3. Apply Routing Strategy within top priority tier
    let selected = tierCandidates[0];

    switch (this.activeStrategy) {
      case 'least_utilized': {
        // Pick key with lowest TPM used in the current 60s window
        tierCandidates.sort((a, b) => a.window.getTPM() - b.window.getTPM());
        selected = tierCandidates[0];
        break;
      }

      case 'round_robin': {
        // Sequential rotation in this priority tier
        const lastIdx = this.roundRobinIndices.get(topPriority) || 0;
        const nextIdx = (lastIdx + 1) % tierCandidates.length;
        this.roundRobinIndices.set(topPriority, nextIdx);
        selected = tierCandidates[nextIdx];
        break;
      }

      case 'cost_optimized': {
        // Pick key with lowest combined token cost
        tierCandidates.sort((a, b) => {
          const costA = a.key.quotas.costPer1kPromptTokens + a.key.quotas.costPer1kCompletionTokens;
          const costB = b.key.quotas.costPer1kPromptTokens + b.key.quotas.costPer1kCompletionTokens;
          return costA - costB;
        });
        selected = tierCandidates[0];
        break;
      }

      case 'priority_weighted':
      default: {
        // Weighted remaining capacity score:
        // score = (1 - (currentRPM / maxRPM)) * weight
        let maxScore = -1;
        for (const candidate of tierCandidates) {
          const rpmUsed = candidate.window.getRPM();
          const rpmLimit = candidate.key.rateLimits.rpm || 1;
          const remainingHeadroom = Math.max(0.05, 1 - (rpmUsed / rpmLimit));
          const score = remainingHeadroom * candidate.key.weight;

          if (score > maxScore) {
            maxScore = score;
            selected = candidate;
          }
        }
        break;
      }
    }

    return { key: selected.key, metric: selected.metric };
  }

  /**
   * Execute request with automated failover and telemetry logging
   */
  public async completePrompt(
    request: RouterExecutionRequest
  ): Promise<RouterExecutionResponse> {
    // Hard error when no enabled keys exist, so misconfiguration is surfaced
    // clearly instead of being masked by the generic rate-limit failure path.
    if (!Array.from(this.keys.values()).some(k => k.enabled)) {
      throw new ProviderAPIError(
        'No enabled LLM routes are available. Configure server-side /api/llm provider keys before routing requests.',
        503
      );
    }

    const maxAttempts = Math.min(4, this.keys.size);
    const excludedKeyIds = new Set<string>();
    const failovers: Array<{ keyId: string; reason: string; statusCode?: number }> = [];

    let attempt = 0;

    while (attempt < maxAttempts) {
      attempt++;
      let selected: { key: LLMKeyConfig; metric: KeyRealtimeMetrics };

      try {
        selected = this.selectKey(request, excludedKeyIds);
      } catch (err: any) {
        // No keys available
        throw new ProviderAPIError(
          `Router failover exhausted (${attempt - 1} attempts failed). ${err.message}`,
          429
        );
      }

      const { key, metric } = selected;
      const window = this.windows.get(key.id)!;
      const llmRun = langsmithService.startRun({
        name: `llm:${key.provider}:${key.model}`,
        runType: 'llm',
        tags: ['llm', key.provider, request.taskType || 'chat'],
        inputs: {
          prompt: request.prompt.slice(0, 2000),
          systemInstruction: request.systemInstruction ? request.systemInstruction.slice(0, 1000) : undefined,
        },
        metadata: {
          keyId: key.id,
          provider: key.provider,
          model: key.model,
          attempt,
          strategy: this.activeStrategy,
        },
      });

      try {
        const result = await executeProviderCall(
          key,
          request.prompt,
          request.systemInstruction,
          0.1,
          request.maxTokens ?? 1024
        );

        // Record successful usage
        const totalTokens = result.promptTokens + result.completionTokens;
        window.recordUsage(totalTokens);

        const cost = calculateTokenCost(
          key.model,
          result.promptTokens,
          result.completionTokens,
          key.quotas.costPer1kPromptTokens,
          key.quotas.costPer1kCompletionTokens
        );

        langsmithService.endRun(llmRun.id, {
          outputs: { content: result.text.slice(0, 2000) },
          tokens: {
            prompt: result.promptTokens,
            completion: result.completionTokens,
            total: totalTokens,
          },
          estimatedCostUsd: cost,
          metadata: { latencyMs: result.latencyMs, failovers: failovers.length },
        });

        metric.totalRequests += 1;
        metric.successfulRequests += 1;
        metric.totalPromptTokens += result.promptTokens;
        metric.totalCompletionTokens += result.completionTokens;
        metric.totalCostUsd = Number((metric.totalCostUsd + cost).toFixed(6));
        metric.lastUsedAt = new Date().toISOString();
        metric.consecutiveErrors = 0;
        metric.averageLatencyMs = metric.averageLatencyMs === 0
          ? result.latencyMs
          : Math.round((metric.averageLatencyMs * 0.8) + (result.latencyMs * 0.2));

        if (metric.status === 'DEGRADED') {
          metric.status = 'HEALTHY';
        }

        this.logAudit({
          id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          timestamp: new Date().toISOString(),
          keyId: key.id,
          provider: key.provider,
          model: key.model,
          taskType: request.taskType || 'chat',
          status: 'SUCCESS',
          latencyMs: result.latencyMs,
          tokens: totalTokens,
          costUsd: cost
        });

        this.saveState();

        return {
          content: result.text,
          keyUsed: {
            id: key.id,
            name: key.name,
            provider: key.provider,
            model: key.model,
            priority: key.priority
          },
          metrics: {
            promptTokens: result.promptTokens,
            completionTokens: result.completionTokens,
            totalTokens,
            estimatedCostUsd: cost,
            latencyMs: result.latencyMs
          },
          routingTrace: {
            attempts: attempt,
            failovers,
            strategyUsed: this.activeStrategy
          }
        };

      } catch (err: any) {
        langsmithService.endRun(llmRun.id, {
          error: err instanceof Error ? err : String(err?.message || err),
          metadata: { statusCode: err?.statusCode },
        });
        metric.totalRequests += 1;
        metric.failedRequests += 1;
        metric.consecutiveErrors += 1;
        metric.lastError = {
          statusCode: err.statusCode,
          message: err.message,
          timestamp: new Date().toISOString()
        };

        const isRateLimit = err.isRateLimit || err.statusCode === 429;
        const isQuota = err.isQuotaExceeded;

        if (isRateLimit) {
          metric.status = 'RATE_LIMITED';
          // 60-second cooldown on rate limits
          metric.cooldownUntil = new Date(Date.now() + 60000).toISOString();
          metric.statusReason = `Hit Rate Limit (HTTP 429). Cooldown for 60s.`;
        } else if (isQuota) {
          metric.status = 'QUOTA_EXHAUSTED';
          metric.statusReason = `Provider reported quota / balance exhaustion.`;
        } else if (metric.consecutiveErrors >= 3) {
          metric.status = 'DEGRADED';
          metric.statusReason = `Repeated errors (${metric.consecutiveErrors} consecutive).`;
        }

        failovers.push({
          keyId: key.id,
          reason: err.message,
          statusCode: err.statusCode
        });

        this.logAudit({
          id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          timestamp: new Date().toISOString(),
          keyId: key.id,
          provider: key.provider,
          model: key.model,
          taskType: request.taskType || 'chat',
          status: 'FAILOVER',
          latencyMs: 0,
          tokens: 0,
          costUsd: 0,
          failoverReason: err.message
        });

        excludedKeyIds.add(key.id);
        this.saveState();
        // Continue loop to failover to next key
      }
    }

    throw new ProviderAPIError(`All eligible keys failed after ${attempt} failover attempts.`, 503);
  }

  private logAudit(entry: RouterAuditLogEntry): void {
    this.auditLogs.unshift(entry);
    if (this.auditLogs.length > 100) {
      this.auditLogs.pop();
    }
  }

  // ---------------------------------------------------------------------------
  // Management & Administrative APIs
  // ---------------------------------------------------------------------------

  public getKeys(): LLMKeyConfig[] {
    return Array.from(this.keys.values());
  }

  public getMetrics(): KeyRealtimeMetrics[] {
    this.refreshMetrics();
    return Array.from(this.metrics.values());
  }

  public getAuditLogs(): RouterAuditLogEntry[] {
    return this.auditLogs;
  }

  public getActiveStrategy(): RoutingStrategy {
    return this.activeStrategy;
  }

  public setStrategy(strategy: RoutingStrategy): void {
    this.activeStrategy = strategy;
  }

  public addKey(config: LLMKeyConfig): void {
    this.keys.set(config.id, config);
    this.initializeKeyMetrics(config.id);
    this.saveState();
  }

  public updateKey(id: string, updates: Partial<LLMKeyConfig>): void {
    const existing = this.keys.get(id);
    if (!existing) return;
    this.keys.set(id, { ...existing, ...updates });
    this.saveState();
  }

  public deleteKey(id: string): void {
    this.keys.delete(id);
    this.metrics.delete(id);
    this.windows.delete(id);
    this.saveState();
  }

  public toggleKey(id: string, enabled?: boolean): void {
    const key = this.keys.get(id);
    if (!key) return;
    key.enabled = enabled !== undefined ? enabled : !key.enabled;
    this.saveState();
    this.refreshMetrics();
  }

  public resetKeyMetrics(id?: string): void {
    if (id) {
      this.windows.get(id)?.reset();
      const m = this.metrics.get(id);
      if (m) {
        m.requestsInCurrentMinute = 0;
        m.tokensInCurrentMinute = 0;
        m.requestsToday = 0;
        m.tokensToday = 0;
        m.totalRequests = 0;
        m.successfulRequests = 0;
        m.failedRequests = 0;
        m.totalPromptTokens = 0;
        m.totalCompletionTokens = 0;
        m.totalCostUsd = 0;
        m.consecutiveErrors = 0;
        m.cooldownUntil = undefined;
        m.status = 'HEALTHY';
        m.statusReason = undefined;
      }
    } else {
      for (const [keyId] of this.keys.entries()) {
        this.resetKeyMetrics(keyId);
      }
      this.auditLogs = [];
    }
    this.saveState();
  }

  public getSystemHealth(): RouterSystemHealth {
    this.refreshMetrics();
    const metricsArr = Array.from(this.metrics.values());
    const keysArr = Array.from(this.keys.values());

    let sysRpm = 0;
    let sysTpm = 0;
    let spendToday = 0;
    let totalTokens = 0;
    let healthyCount = 0;
    let rateLimitedCount = 0;
    let exhaustedCount = 0;

    metricsArr.forEach(m => {
      sysRpm += m.requestsInCurrentMinute;
      sysTpm += m.tokensInCurrentMinute;
      spendToday += m.totalCostUsd;
      totalTokens += (m.totalPromptTokens + m.totalCompletionTokens);
      if (m.status === 'HEALTHY') healthyCount++;
      if (m.status === 'RATE_LIMITED') rateLimitedCount++;
      if (m.status === 'QUOTA_EXHAUSTED') exhaustedCount++;
    });

    return {
      activeKeysCount: keysArr.filter(k => k.enabled).length,
      totalConfiguredKeys: keysArr.length,
      healthyKeys: healthyCount,
      rateLimitedKeys: rateLimitedCount,
      exhaustedKeys: exhaustedCount,
      systemRPM: sysRpm,
      systemTPM: sysTpm,
      totalSpendTodayUsd: Number(spendToday.toFixed(4)),
      lifetimeTokens: totalTokens,
      activeStrategy: this.activeStrategy
    };
  }
}

// Export singleton helper
export const routerEngine = SmartLLMRouter.getInstance();

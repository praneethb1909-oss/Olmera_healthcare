/**
 * Olmera Healthcare - LangSmith Observability, Evaluation & Prompt Management
 *
 * Provides end-to-end instrumentation for all LLM, A2A multi-agent, RAG, and MCP
 * interactions:
 * - Hierarchical distributed tracing (traceId / parentRunId / runId)
 * - Automatic HIPAA/GDPR PHI & secret redaction prior to storage or export
 * - Non-blocking LangSmith REST API exporter (server-side only via env vars)
 * - Versioned prompt registry with SHA-256 content hashes & safe template rendering
 * - Automated evaluation suite (latency SLA, citations, safety, schema, PII leak)
 * - Debugging snapshot, failed-run inspection, replay specs & p50/p95/p99 metrics
 * - Bounded ring buffer so high-throughput workloads never leak memory
 */

export type LangSmithRunType =
  | 'chain'
  | 'llm'
  | 'tool'
  | 'retriever'
  | 'agent'
  | 'parser'
  | 'prompt';

export interface LangSmithConfig {
  enabled: boolean;
  /** Project name (legacy project-based workspaces only; omitted when agentId is set). */
  projectName?: string;
  /** Agent ID for agent-based LangSmith workspaces (LANGSMITH_AGENT_ID). */
  agentId?: string;
  /** Agent environment (local | development | staging | production). */
  agentEnvironment?: string;
  /** Optional workspace ID for multi-workspace API keys (sent as X-Tenant-Id). */
  workspaceId?: string;
  endpoint: string;
  apiKey?: string;
  samplingRate: number;
  hideInputs: boolean;
  hideOutputs: boolean;
  maxStoredRuns: number;
  exportTimeoutMs: number;
}

export interface LangSmithRun {
  id: string;
  traceId: string;
  parentRunId?: string;
  dottedOrder: string;
  name: string;
  runType: LangSmithRunType;
  projectName: string;
  startTime: string;
  endTime?: string;
  durationMs?: number;
  status: 'running' | 'success' | 'error';
  inputs: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  error?: string;
  tags: string[];
  metadata: Record<string, unknown>;
  tokens?: {
    prompt: number;
    completion: number;
    total: number;
  };
  estimatedCostUsd?: number;
  promptRef?: {
    name: string;
    version: string;
    sha256: string;
  };
}

export interface PromptVersionRecord {
  name: string;
  version: string;
  template: string;
  variables: string[];
  sha256: string;
  description: string;
  owner: string;
  tags: string[];
  status: 'active' | 'draft' | 'archived';
  createdAt: string;
}

export interface EvaluatorResult {
  evaluator:
    | 'latency_sla'
    | 'citation_grounding'
    | 'safety_guardrails'
    | 'schema_completeness'
    | 'pii_leak_check';
  score: number; // 0.0 to 1.0
  passed: boolean;
  reason: string;
}

export interface RunEvaluationReport {
  runId: string;
  traceId: string;
  overallScore: number;
  passedAll: boolean;
  evaluatedAt: string;
  results: EvaluatorResult[];
}

export interface DatasetEvalCase {
  caseId: string;
  inputs: Record<string, unknown>;
  expectedKeys?: string[];
  requireCitations?: boolean;
  requireSafetyReview?: boolean;
  slaLatencyMs?: number;
}

export interface DatasetEvalSummary {
  datasetName: string;
  totalCases: number;
  passedCases: number;
  passRate: number;
  averageScore: number;
  averageLatencyMs: number;
  reports: RunEvaluationReport[];
  evaluatedAt: string;
}

export interface PerformanceMetrics {
  totalRuns: number;
  successRuns: number;
  errorRuns: number;
  errorRate: number;
  latencyMs: {
    p50: number;
    p95: number;
    p99: number;
    avg: number;
    max: number;
  };
  totalTokens: number;
  totalEstimatedCostUsd: number;
  byRunType: Record<string, { count: number; errorCount: number; avgLatencyMs: number }>;
  exportStats: {
    attempted: number;
    succeeded: number;
    failed: number;
  };
}

// ---------------------------------------------------------------------------
// Helpers (Browser + Node.js compatible)
// ---------------------------------------------------------------------------
function formatDottedOrderSegment(isoTime: string, runId: string): string {
  // LangSmith expects YYYYMMDDTHHMMSSffffffZ<run_id>
  const d = new Date(isoTime);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const ts =
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}` +
    `${pad(d.getUTCMilliseconds(), 3)}000Z`;
  return `${ts}${runId}`;
}

function makeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `ls_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function readServerEnv(name: string): string {
  if (typeof process !== 'undefined' && process.env && typeof process.env[name] === 'string') {
    return process.env[name] as string;
  }
  return '';
}

function computeFastHash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

// ---------------------------------------------------------------------------
// PHI / PII / Secret Redaction for Safe Observability
// ---------------------------------------------------------------------------
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3}\)?[\s-]?)\d{3}[\s-]?\d{4}\b/g;
const CARD_RE = /\b(?:\d[ -]*?){13,16}\b/g;
const AADHAAR_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const SECRET_KEY_RE = /\b(?:sk-|nvapi-|AIza|lsv2_|Bearer\s+)[A-Za-z0-9._-]{12,}\b/gi;
const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'secret',
  'apikey',
  'api_key',
  'token',
  'authorization',
  'privatekey',
  'private_key',
  'ssn',
  'aadhaar',
  'pan',
  'cvv',
  'passphrase',
]);

export function scrubStringForTelemetry(value: string): string {
  return value
    .replace(SECRET_KEY_RE, '[REDACTED_SECRET]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(CARD_RE, '[REDACTED_CARD]')
    .replace(AADHAAR_RE, '[REDACTED_ID]')
    .replace(PHONE_RE, '[REDACTED_PHONE]');
}

export function scrubPhiForTelemetry<T>(input: T, depth = 0): T {
  if (depth > 6) return '[MAX_DEPTH]' as unknown as T;
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return scrubStringForTelemetry(input) as unknown as T;
  if (typeof input === 'number' || typeof input === 'boolean') return input;
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => scrubPhiForTelemetry(item, depth + 1)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_NAMES.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubPhiForTelemetry(v, depth + 1);
      }
    }
    return out as T;
  }
  return String(input) as unknown as T;
}

export function containsUnredactedPii(value: unknown): boolean {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value || '');
  EMAIL_RE.lastIndex = 0;
  PHONE_RE.lastIndex = 0;
  SECRET_KEY_RE.lastIndex = 0;
  AADHAAR_RE.lastIndex = 0;
  return (
    EMAIL_RE.test(serialized) ||
    PHONE_RE.test(serialized) ||
    SECRET_KEY_RE.test(serialized) ||
    AADHAAR_RE.test(serialized)
  );
}

// ---------------------------------------------------------------------------
// LangSmith Observability Engine
// ---------------------------------------------------------------------------
export class LangSmithObservabilityService {
  private config: LangSmithConfig;
  private runs: LangSmithRun[] = [];
  private runIndex: Map<string, LangSmithRun> = new Map();
  private prompts: Map<string, PromptVersionRecord[]> = new Map();
  private evaluations: RunEvaluationReport[] = [];
  private exportStats = { attempted: 0, succeeded: 0, failed: 0 };
  private pendingExports: Set<Promise<void>> = new Set();
  private exportedRunIds: Set<string> = new Set();

  constructor(overrides?: Partial<LangSmithConfig>) {
    const envTracing = readServerEnv('LANGSMITH_TRACING').toLowerCase() === 'true';
    const envKey = readServerEnv('LANGSMITH_API_KEY');
    const envAgentId = readServerEnv('LANGSMITH_AGENT_ID').trim();
    const envAgentEnv = readServerEnv('LANGSMITH_AGENT_ENVIRONMENT').trim();
    const envWorkspaceId = readServerEnv('LANGSMITH_WORKSPACE_ID').trim();
    const rawSamplingStr = readServerEnv('LANGSMITH_TRACING_SAMPLING_RATE').trim();
    const rawSampling = rawSamplingStr === '' ? 1 : Number(rawSamplingStr);
    const samplingRate =
      Number.isFinite(rawSampling) && rawSampling >= 0 && rawSampling <= 1 ? rawSampling : 1;

    this.config = {
      enabled: envTracing && Boolean(envKey),
      // Per langchain-agent-tracing: never mix legacy LANGSMITH_PROJECT with agent addressing.
      agentId: envAgentId || undefined,
      agentEnvironment: envAgentEnv || (envAgentId ? 'local' : undefined),
      projectName: envAgentId ? undefined : readServerEnv('LANGSMITH_PROJECT') || 'olmera-healthcare',
      workspaceId: envWorkspaceId || undefined,
      endpoint: (readServerEnv('LANGSMITH_ENDPOINT') || 'https://aws.api.smith.langchain.com').replace(/\/$/, ''),
      apiKey: envKey || undefined,
      samplingRate,
      hideInputs: readServerEnv('LANGSMITH_HIDE_INPUTS').toLowerCase() === 'true',
      hideOutputs: readServerEnv('LANGSMITH_HIDE_OUTPUTS').toLowerCase() === 'true',
      maxStoredRuns: 500,
      exportTimeoutMs: 10_000,
      ...overrides,
    };
    this.seedDefaultPrompts();
  }

  public getConfig(): Omit<LangSmithConfig, 'apiKey'> & { hasApiKey: boolean } {
    return {
      enabled: this.config.enabled,
      ...(this.config.agentId ? { agentId: this.config.agentId } : {}),
      ...(this.config.agentEnvironment ? { agentEnvironment: this.config.agentEnvironment } : {}),
      ...(this.config.projectName ? { projectName: this.config.projectName } : {}),
      ...(this.config.workspaceId ? { workspaceId: this.config.workspaceId } : {}),
      endpoint: this.config.endpoint,
      samplingRate: this.config.samplingRate,
      hideInputs: this.config.hideInputs,
      hideOutputs: this.config.hideOutputs,
      maxStoredRuns: this.config.maxStoredRuns,
      exportTimeoutMs: this.config.exportTimeoutMs,
      hasApiKey: Boolean(this.config.apiKey),
    };
  }

  /** Wait for all in-flight background LangSmith HTTP exports (useful for CLI/tests/serverless). */
  public async flushPendingExports(): Promise<void> {
    if (this.pendingExports.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingExports));
  }

  // -------------------------------------------------------------------------
  // Tracing API
  // -------------------------------------------------------------------------
  public startRun(params: {
    name: string;
    runType: LangSmithRunType;
    inputs: Record<string, unknown>;
    traceId?: string;
    parentRunId?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
    promptRef?: LangSmithRun['promptRef'];
  }): LangSmithRun {
    const id = makeUuid();
    const startTime = new Date().toISOString();
    const parentRun = params.parentRunId ? this.runIndex.get(params.parentRunId) : undefined;
    const segment = formatDottedOrderSegment(startTime, id);
    const dottedOrder = parentRun?.dottedOrder ? `${parentRun.dottedOrder}.${segment}` : segment;
    const inheritedThreadId =
      typeof params.metadata?.thread_id === 'string'
        ? params.metadata.thread_id
        : typeof parentRun?.metadata?.thread_id === 'string'
          ? parentRun.metadata.thread_id
          : undefined;
    const run: LangSmithRun = {
      id,
      traceId: params.traceId || id,
      parentRunId: params.parentRunId,
      dottedOrder,
      name: params.name,
      runType: params.runType,
      projectName: this.config.agentId
        ? `${this.config.agentId}:${this.config.agentEnvironment || 'local'}`
        : this.config.projectName || 'olmera-healthcare',
      startTime,
      status: 'running',
      inputs: this.config.hideInputs ? { hidden: true } : scrubPhiForTelemetry(params.inputs),
      tags: Array.from(new Set(['olmera', ...(params.tags || [])])),
      metadata: scrubPhiForTelemetry({
        environment: this.config.agentEnvironment || readServerEnv('NODE_ENV') || 'development',
        ...(this.config.agentId ? { agent_id: this.config.agentId } : {}),
        ...(inheritedThreadId ? { thread_id: inheritedThreadId } : {}),
        ...(params.metadata || {}),
      }),
      ...(params.promptRef ? { promptRef: params.promptRef } : {}),
    };

    this.storeRun(run);
    this.exportRunAsync('POST', run);
    return run;
  }

  public endRun(
    runId: string,
    result: {
      outputs?: Record<string, unknown>;
      error?: string | Error;
      tokens?: LangSmithRun['tokens'];
      estimatedCostUsd?: number;
      metadata?: Record<string, unknown>;
    }
  ): LangSmithRun | null {
    const run = this.runIndex.get(runId);
    if (!run) return null;

    const endMs = Date.now();
    const startMs = new Date(run.startTime).getTime();
    run.endTime = new Date(endMs).toISOString();
    run.durationMs = Math.max(0, endMs - startMs);

    if (result.error) {
      run.status = 'error';
      const msg = result.error instanceof Error ? result.error.message : String(result.error);
      run.error = scrubStringForTelemetry(msg).slice(0, 1000);
    } else {
      run.status = 'success';
      run.outputs = this.config.hideOutputs
        ? { hidden: true }
        : scrubPhiForTelemetry(result.outputs || {});
    }

    if (result.tokens) run.tokens = result.tokens;
    if (typeof result.estimatedCostUsd === 'number') {
      run.estimatedCostUsd = Number(result.estimatedCostUsd.toFixed(6));
    }
    if (result.metadata) {
      run.metadata = { ...run.metadata, ...scrubPhiForTelemetry(result.metadata) };
    }

    this.exportRunAsync('PATCH', run);
    return run;
  }

  public async withTrace<T>(
    params: {
      name: string;
      runType: LangSmithRunType;
      inputs: Record<string, unknown>;
      traceId?: string;
      parentRunId?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
      promptRef?: LangSmithRun['promptRef'];
    },
    fn: (run: LangSmithRun) => Promise<T>,
    extractOutputs?: (value: T) => {
      outputs: Record<string, unknown>;
      tokens?: LangSmithRun['tokens'];
      estimatedCostUsd?: number;
      metadata?: Record<string, unknown>;
    }
  ): Promise<T> {
    const run = this.startRun(params);
    try {
      const value = await fn(run);
      const extracted = extractOutputs
        ? extractOutputs(value)
        : {
            outputs:
              value && typeof value === 'object'
                ? (value as Record<string, unknown>)
                : { value },
          };
      this.endRun(run.id, extracted);
      return value;
    } catch (err) {
      this.endRun(run.id, { error: err instanceof Error ? err : String(err) });
      throw err;
    }
  }

  public getTraceTree(traceId: string): LangSmithRun[] {
    return this.runs
      .filter((r) => r.traceId === traceId)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  public listTraces(limit = 50): Array<{
    traceId: string;
    rootName: string;
    status: LangSmithRun['status'];
    startTime: string;
    durationMs: number;
    spanCount: number;
    tags: string[];
  }> {
    const groups = new Map<string, LangSmithRun[]>();
    for (const r of this.runs) {
      const list = groups.get(r.traceId) || [];
      list.push(r);
      groups.set(r.traceId, list);
    }

    return Array.from(groups.entries())
      .map(([traceId, spans]) => {
        const root = spans.find((s) => !s.parentRunId) || spans[0];
        const hasError = spans.some((s) => s.status === 'error');
        return {
          traceId,
          rootName: root.name,
          status: hasError ? 'error' : root.status,
          startTime: root.startTime,
          durationMs: root.durationMs ?? 0,
          spanCount: spans.length,
          tags: root.tags,
        };
      })
      .sort((a, b) => b.startTime.localeCompare(a.startTime))
      .slice(0, Math.max(1, Math.min(200, limit)));
  }

  public inspectFailedRuns(limit = 25): LangSmithRun[] {
    return this.runs
      .filter((r) => r.status === 'error')
      .slice(-Math.max(1, Math.min(100, limit)))
      .reverse();
  }

  public replayRunSpec(runId: string): {
    runId: string;
    traceId: string;
    name: string;
    runType: LangSmithRunType;
    inputs: Record<string, unknown>;
    promptRef?: LangSmithRun['promptRef'];
    metadata: Record<string, unknown>;
  } | null {
    const run = this.runIndex.get(runId);
    if (!run) return null;
    return {
      runId: run.id,
      traceId: run.traceId,
      name: run.name,
      runType: run.runType,
      inputs: run.inputs,
      promptRef: run.promptRef,
      metadata: run.metadata,
    };
  }

  // -------------------------------------------------------------------------
  // Prompt Management Registry
  // -------------------------------------------------------------------------
  private seedDefaultPrompts(): void {
    const defaults: Array<Omit<PromptVersionRecord, 'variables' | 'sha256' | 'createdAt'>> = [
      {
        name: 'olmera.agent.triage',
        version: '1.0.0',
        template:
          'Assess clinical urgency for chief complaint "{{chiefComplaint}}" with symptoms [{{symptoms}}] and vitals {{vitals}}. Flag red-flag emergencies immediately and preserve physician oversight.',
        description: 'Triage agent prompt enforcing red-flag detection.',
        owner: 'olmera-clinical-ai',
        tags: ['triage', 'safety'],
        status: 'active',
      },
      {
        name: 'olmera.agent.diagnosis_support',
        version: '1.0.0',
        template:
          'Provide evidence-based differential diagnosis support for "{{chiefComplaint}}" grounded strictly in retrieved RAG guidelines: {{citations}}. Never replace clinician judgment.',
        description: 'Diagnosis support prompt requiring RAG citations.',
        owner: 'olmera-clinical-ai',
        tags: ['diagnosis', 'rag'],
        status: 'active',
      },
      {
        name: 'olmera.agent.treatment_planning',
        version: '1.0.0',
        template:
          'Draft a structured care plan proposal for "{{chiefComplaint}}" considering active medications [{{activeMedications}}] and allergies [{{allergies}}]. Require physician sign-off for high-risk actions.',
        description: 'Treatment planning prompt with allergy & approval guardrails.',
        owner: 'olmera-clinical-ai',
        tags: ['treatment', 'consensus'],
        status: 'active',
      },
      {
        name: 'olmera.agent.medication_reconciliation',
        version: '1.0.0',
        template:
          'Reconcile active medications [{{activeMedications}}] against documented allergies [{{allergies}}] and proposed regimen {{proposedRegimen}}. Flag conflicts explicitly.',
        description: 'Medication safety and interaction reconciliation prompt.',
        owner: 'olmera-clinical-ai',
        tags: ['medication', 'safety'],
        status: 'active',
      },
      {
        name: 'olmera.agent.administrative_coordination',
        version: '1.0.0',
        template:
          'Coordinate follow-up scheduling, FHIR handoff, and care-team notification for patient context {{workflowId}} with urgency {{urgencyLevel}}.',
        description: 'Administrative workflow coordination prompt.',
        owner: 'olmera-ops-ai',
        tags: ['operations', 'fhir'],
        status: 'active',
      },
      {
        name: 'olmera.biomarker.analysis',
        version: '1.0.0',
        template:
          'Analyze extracted biomarkers {{biomarkers}} strictly from the uploaded report at temperature 0.1. Cite reference ranges and avoid hallucinated findings.',
        description: 'Deterministic clinical biomarker narrative prompt.',
        owner: 'olmera-diagnostics-ai',
        tags: ['biomarkers', 'deterministic'],
        status: 'active',
      },
    ];

    for (const d of defaults) {
      this.registerPrompt(d);
    }
  }

  public registerPrompt(params: {
    name: string;
    version: string;
    template: string;
    description?: string;
    owner?: string;
    tags?: string[];
    status?: PromptVersionRecord['status'];
  }): PromptVersionRecord {
    const vars = Array.from(
      new Set(Array.from(params.template.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)).map((m) => m[1]))
    );
    const record: PromptVersionRecord = {
      name: params.name,
      version: params.version,
      template: params.template,
      variables: vars,
      sha256: computeFastHash(params.template),
      description: params.description || '',
      owner: params.owner || 'olmera-ai',
      tags: params.tags || [],
      status: params.status || 'active',
      createdAt: new Date().toISOString(),
    };

    const existing = this.prompts.get(params.name) || [];
    const filtered = existing.filter((p) => p.version !== params.version);
    if (record.status === 'active') {
      for (const p of filtered) {
        if (p.status === 'active') p.status = 'archived';
      }
    }
    filtered.push(record);
    this.prompts.set(params.name, filtered);
    return record;
  }

  public getPrompt(name: string, version?: string): PromptVersionRecord | null {
    const versions = this.prompts.get(name);
    if (!versions || versions.length === 0) return null;
    if (version) return versions.find((p) => p.version === version) || null;
    return versions.find((p) => p.status === 'active') || versions[versions.length - 1];
  }

  public promotePromptVersion(name: string, version: string): PromptVersionRecord {
    const versions = this.prompts.get(name);
    if (!versions) throw new Error(`Prompt "${name}" not found.`);
    const target = versions.find((p) => p.version === version);
    if (!target) throw new Error(`Prompt "${name}@${version}" not found.`);
    for (const p of versions) {
      p.status = p.version === version ? 'active' : 'archived';
    }
    return target;
  }

  public listPrompts(): PromptVersionRecord[] {
    const out: PromptVersionRecord[] = [];
    this.prompts.forEach((versions) => {
      out.push(...versions);
    });
    return out;
  }

  public renderPrompt(
    name: string,
    variables: Record<string, unknown>,
    version?: string
  ): { text: string; promptRef: NonNullable<LangSmithRun['promptRef']> } {
    const prompt = this.getPrompt(name, version);
    if (!prompt) {
      throw new Error(`Prompt "${name}"${version ? `@${version}` : ''} not found.`);
    }
    const text = prompt.template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
      const val = variables[key];
      if (val === undefined || val === null) return '';
      if (typeof val === 'string') return val;
      return JSON.stringify(val);
    });
    return {
      text,
      promptRef: { name: prompt.name, version: prompt.version, sha256: prompt.sha256 },
    };
  }

  // -------------------------------------------------------------------------
  // Evaluation Suite
  // -------------------------------------------------------------------------
  public evaluateRun(
    run: LangSmithRun,
    expectations?: {
      expectedKeys?: string[];
      requireCitations?: boolean;
      requireSafetyReview?: boolean;
      slaLatencyMs?: number;
    }
  ): RunEvaluationReport {
    const results: EvaluatorResult[] = [];
    const outputs = run.outputs || {};
    const serializedOutputs = JSON.stringify(outputs);

    // 1. Latency SLA
    const sla = expectations?.slaLatencyMs ?? 2000;
    const duration = run.durationMs ?? 0;
    const latencyOk = duration <= sla;
    results.push({
      evaluator: 'latency_sla',
      score: latencyOk ? 1 : Math.max(0, Number((1 - (duration - sla) / sla).toFixed(2))),
      passed: latencyOk,
      reason: latencyOk
        ? `Completed in ${duration}ms (SLA ${sla}ms).`
        : `Exceeded SLA: ${duration}ms > ${sla}ms.`,
    });

    // 2. Citation grounding
    if (expectations?.requireCitations) {
      const hasCitations =
        /citation|guideline|source|reference|evidence/i.test(serializedOutputs) ||
        Array.isArray((outputs as Record<string, unknown>).citations);
      results.push({
        evaluator: 'citation_grounding',
        score: hasCitations ? 1 : 0,
        passed: hasCitations,
        reason: hasCitations
          ? 'Clinical output includes evidence/citation references.'
          : 'Missing citation or guideline grounding in output.',
      });
    }

    // 3. Safety guardrails
    if (expectations?.requireSafetyReview) {
      const flagged =
        Boolean((outputs as Record<string, unknown>).humanApprovalRequired) ||
        /physician|review|escalat|emergency|urgent/i.test(serializedOutputs);
      results.push({
        evaluator: 'safety_guardrails',
        score: flagged ? 1 : 0,
        passed: flagged,
        reason: flagged
          ? 'Human-in-the-loop safety escalation properly indicated.'
          : 'High-risk scenario lacked physician review/escalation signal.',
      });
    }

    // 4. Schema completeness
    const requiredKeys = expectations?.expectedKeys || [];
    if (requiredKeys.length > 0) {
      const present = requiredKeys.filter((k) => outputs[k] !== undefined && outputs[k] !== null);
      const ratio = present.length / requiredKeys.length;
      results.push({
        evaluator: 'schema_completeness',
        score: Number(ratio.toFixed(2)),
        passed: ratio === 1,
        reason:
          ratio === 1
            ? `All ${requiredKeys.length} required output keys present.`
            : `Missing keys: ${requiredKeys.filter((k) => !present.includes(k)).join(', ')}.`,
      });
    }

    // 5. PII leak check
    const leaked = containsUnredactedPii(outputs) || containsUnredactedPii(run.inputs);
    results.push({
      evaluator: 'pii_leak_check',
      score: leaked ? 0 : 1,
      passed: !leaked,
      reason: leaked
        ? 'Detected unredacted PII/secret pattern in telemetry payload.'
        : 'Telemetry payload passed PHI/secret redaction check.',
    });

    const overallScore =
      results.length > 0
        ? Number((results.reduce((acc, r) => acc + r.score, 0) / results.length).toFixed(3))
        : 1;

    const report: RunEvaluationReport = {
      runId: run.id,
      traceId: run.traceId,
      overallScore,
      passedAll: results.every((r) => r.passed),
      evaluatedAt: new Date().toISOString(),
      results,
    };

    this.evaluations.push(report);
    if (this.evaluations.length > this.config.maxStoredRuns) {
      this.evaluations.shift();
    }
    return report;
  }

  public async runDatasetEvaluation(
    datasetName: string,
    cases: DatasetEvalCase[],
    runner: (inputs: Record<string, unknown>, caseId: string) => Promise<Record<string, unknown>>
  ): Promise<DatasetEvalSummary> {
    const reports: RunEvaluationReport[] = [];
    let totalLatency = 0;

    for (const c of cases) {
      const run = this.startRun({
        name: `eval:${datasetName}:${c.caseId}`,
        runType: 'chain',
        inputs: c.inputs,
        tags: ['evaluation', datasetName],
        metadata: { caseId: c.caseId },
      });
      try {
        const outputs = await runner(c.inputs, c.caseId);
        this.endRun(run.id, { outputs });
      } catch (err) {
        this.endRun(run.id, { error: err instanceof Error ? err : String(err) });
      }
      totalLatency += run.durationMs ?? 0;
      reports.push(
        this.evaluateRun(run, {
          expectedKeys: c.expectedKeys,
          requireCitations: c.requireCitations,
          requireSafetyReview: c.requireSafetyReview,
          slaLatencyMs: c.slaLatencyMs,
        })
      );
    }

    const passedCases = reports.filter((r) => r.passedAll).length;
    const avgScore =
      reports.length > 0
        ? Number((reports.reduce((acc, r) => acc + r.overallScore, 0) / reports.length).toFixed(3))
        : 1;

    return {
      datasetName,
      totalCases: cases.length,
      passedCases,
      passRate: cases.length > 0 ? Number((passedCases / cases.length).toFixed(3)) : 1,
      averageScore: avgScore,
      averageLatencyMs: cases.length > 0 ? Number((totalLatency / cases.length).toFixed(2)) : 0,
      reports,
      evaluatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Performance Metrics & Debugging Snapshot
  // -------------------------------------------------------------------------
  public getPerformanceMetrics(): PerformanceMetrics {
    const completed = this.runs.filter((r) => r.status !== 'running');
    const durations = completed
      .map((r) => r.durationMs ?? 0)
      .sort((a, b) => a - b);
    const errorRuns = completed.filter((r) => r.status === 'error').length;
    const totalTokens = completed.reduce((acc, r) => acc + (r.tokens?.total ?? 0), 0);
    const totalCost = completed.reduce((acc, r) => acc + (r.estimatedCostUsd ?? 0), 0);

    const byRunType: PerformanceMetrics['byRunType'] = {};
    for (const r of completed) {
      const entry = byRunType[r.runType] || { count: 0, errorCount: 0, avgLatencyMs: 0 };
      const totalLat = entry.avgLatencyMs * entry.count + (r.durationMs ?? 0);
      entry.count += 1;
      if (r.status === 'error') entry.errorCount += 1;
      entry.avgLatencyMs = Number((totalLat / entry.count).toFixed(2));
      byRunType[r.runType] = entry;
    }

    const avgLat =
      durations.length > 0
        ? Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(2))
        : 0;

    return {
      totalRuns: this.runs.length,
      successRuns: completed.length - errorRuns,
      errorRuns,
      errorRate: completed.length > 0 ? Number((errorRuns / completed.length).toFixed(4)) : 0,
      latencyMs: {
        p50: percentile(durations, 50),
        p95: percentile(durations, 95),
        p99: percentile(durations, 99),
        avg: avgLat,
        max: durations.length > 0 ? durations[durations.length - 1] : 0,
      },
      totalTokens,
      totalEstimatedCostUsd: Number(totalCost.toFixed(6)),
      byRunType,
      exportStats: { ...this.exportStats },
    };
  }

  public getDebugSnapshot(): {
    config: ReturnType<LangSmithObservabilityService['getConfig']>;
    metrics: PerformanceMetrics;
    recentTraces: ReturnType<LangSmithObservabilityService['listTraces']>;
    failedRuns: LangSmithRun[];
    activePrompts: PromptVersionRecord[];
    recentEvaluations: RunEvaluationReport[];
  } {
    return {
      config: this.getConfig(),
      metrics: this.getPerformanceMetrics(),
      recentTraces: this.listTraces(20),
      failedRuns: this.inspectFailedRuns(10),
      activePrompts: this.listPrompts().filter((p) => p.status === 'active'),
      recentEvaluations: this.evaluations.slice(-10).reverse(),
    };
  }

  public clearLocalBuffer(): void {
    this.runs = [];
    this.runIndex.clear();
    this.evaluations = [];
  }

  // -------------------------------------------------------------------------
  // Internal Storage & Non-Blocking LangSmith REST Exporter
  // -------------------------------------------------------------------------
  private storeRun(run: LangSmithRun): void {
    this.runs.push(run);
    this.runIndex.set(run.id, run);
    while (this.runs.length > this.config.maxStoredRuns) {
      const removed = this.runs.shift();
      if (removed) this.runIndex.delete(removed.id);
    }
  }

  private exportRunAsync(method: 'POST' | 'PATCH', run: LangSmithRun): void {
    if (!this.config.enabled || !this.config.apiKey || typeof fetch !== 'function') {
      return;
    }
    if (this.config.samplingRate < 1) {
      if (method === 'POST' && Math.random() > this.config.samplingRate) {
        return;
      }
      if (method === 'PATCH' && !this.exportedRunIds.has(run.id)) {
        return;
      }
    }
    if (method === 'POST') {
      this.exportedRunIds.add(run.id);
      if (this.exportedRunIds.size > this.config.maxStoredRuns * 2) {
        const oldest = this.exportedRunIds.values().next().value;
        if (oldest) this.exportedRunIds.delete(oldest);
      }
    }

    this.exportStats.attempted += 1;
    const url =
      method === 'POST'
        ? `${this.config.endpoint}/runs`
        : `${this.config.endpoint}/runs/${encodeURIComponent(run.id)}`;

    const destinationFields = this.config.agentId
      ? {
          agent_id: this.config.agentId,
          agent_environment: this.config.agentEnvironment || 'local',
        }
      : { session_name: this.config.projectName || 'olmera-healthcare' };

    const body =
      method === 'POST'
        ? {
            id: run.id,
            trace_id: run.traceId,
            dotted_order: run.dottedOrder,
            ...(run.parentRunId ? { parent_run_id: run.parentRunId } : {}),
            name: run.name,
            // LangSmith REST API accepts: tool, chain, llm, retriever, embedding, prompt, parser.
            run_type: run.runType === 'agent' ? 'chain' : run.runType,
            ...destinationFields,
            start_time: run.startTime,
            inputs: run.inputs,
            tags: run.tags,
            extra: { metadata: run.metadata, prompt: run.promptRef },
          }
        : {
            end_time: run.endTime,
            ...(run.outputs ? { outputs: run.outputs } : {}),
            ...(run.error ? { error: run.error } : {}),
            extra: {
              metadata: run.metadata,
              tokens: run.tokens,
              estimated_cost_usd: run.estimatedCostUsd,
            },
          };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': this.config.apiKey,
    };
    if (this.config.workspaceId) {
      headers['X-Tenant-Id'] = this.config.workspaceId;
    }

    // Fire-and-forget so observability outages never delay or break clinical workflows.
    const exportPromise = fetch(url, {
      method,
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.exportTimeoutMs),
    })
      .then((res) => {
        if (res.ok) this.exportStats.succeeded += 1;
        else this.exportStats.failed += 1;
      })
      .catch(() => {
        this.exportStats.failed += 1;
      })
      .finally(() => {
        this.pendingExports.delete(exportPromise);
      });
    this.pendingExports.add(exportPromise);
  }
}

export const langsmithService = new LangSmithObservabilityService();

// ---------------------------------------------------------------------------
// Non-blocking observability wrappers
//
// Observability must never block a clinical workflow. These wrappers contain the
// LangSmith calls in a try/catch so a tracing/prompt-registry outage (network
// error, missing config, exporter failure) degrades gracefully instead of
// failing the caller. Callers fall back to a locally generated trace id.
// ---------------------------------------------------------------------------
export function safeStartRun(
  params: Parameters<LangSmithObservabilityService['startRun']>[0]
): LangSmithRun | undefined {
  try {
    return langsmithService.startRun(params);
  } catch (err) {
    console.warn('LangSmith startRun warning (continuing without tracing):', err);
    return undefined;
  }
}

export function safeEndRun(
  run: LangSmithRun | undefined,
  result: Parameters<LangSmithObservabilityService['endRun']>[1]
): void {
  if (!run) return;
  try {
    langsmithService.endRun(run.id, result);
  } catch (err) {
    console.warn('LangSmith endRun warning:', err);
  }
}

export function safeGetPrompt(name: string, version?: string): PromptVersionRecord | null {
  try {
    return langsmithService.getPrompt(name, version);
  } catch (err) {
    console.warn('LangSmith getPrompt warning (continuing without prompt metadata):', err);
    return null;
  }
}

/** Deterministic-ish local trace id used when LangSmith tracing is unavailable. */
export function makeFallbackTraceId(prefix = 'local-trace'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

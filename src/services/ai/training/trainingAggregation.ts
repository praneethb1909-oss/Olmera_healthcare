/**
 * Olmera Healthcare - Training Aggregation (pure, environment-agnostic)
 *
 * Shared by the browser recorder and the serverless training endpoint. It
 * enforces the de-identification + validation protocols and derives improved
 * parameters for the offline clinical research engine from aggregated,
 * de-identified model outputs. Contains no browser or Node APIs so it can run
 * identically in both runtimes.
 */

import type { LearnedParameters, TrainingSample } from './trainingTypes';
import { EMPTY_LEARNED_PARAMETERS } from './trainingTypes';

const PII_PATTERNS: RegExp[] = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email
  /\+?\d[\d\s().-]{6,}\d/, // phone / long number
  /\b\d{1,3}\s*(?:years?|yrs?|y\/o)\b/i, // age
  /\b(?:mrn|nhs|ssn|aadhaar)\b\s*[:#]?\s*\w+/i, // identifiers
];

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'has', 'have', 'had',
  'not', 'but', 'you', 'your', 'our', 'can', 'may', 'will', 'would', 'should', 'could', 'about',
  'into', 'than', 'then', 'them', 'they', 'their', 'there', 'here', 'when', 'what', 'which', 'who',
  'how', 'why', 'also', 'any', 'all', 'more', 'most', 'some', 'such', 'only', 'over', 'under',
  'use', 'used', 'using', 'based', 'including', 'include', 'due', 'per', 'each', 'both', 'other',
  'patient', 'clinical', 'please', 'consider', 'recommend', 'assessment', 'summary', 'findings',
]);

/**
 * Strips direct patient identifiers (emails, phones, ages, id numbers) and
 * collapses whitespace so only de-identified clinical text is persisted.
 */
export function sanitizeClinicalText(text: string, maxLength = 240): string {
  let scrubbed = String(text || '');
  for (const pattern of PII_PATTERNS) {
    scrubbed = scrubbed.replace(new RegExp(pattern.source, pattern.flags.includes('i') ? 'gi' : 'g'), '[redacted]');
  }
  return scrubbed.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** True when text still contains a detectable direct identifier. */
export function containsPiiPattern(text: string): boolean {
  const value = String(text || '');
  return PII_PATTERNS.some((pattern) => pattern.test(value));
}

export interface SampleValidationResult {
  valid: boolean;
  errors: string[];
  sample?: TrainingSample;
}

/**
 * Validates and normalises a raw training sample. Invalid samples are rejected
 * (never aggregated) and unredacted identifiers are stripped before storage so
 * the protocol fails safe.
 */
export function validateTrainingSample(raw: unknown): SampleValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { valid: false, errors: ['malformed sample'] };
  const s = raw as Record<string, unknown>;

  const modelId = typeof s.modelId === 'string' ? s.modelId : '';
  if (!modelId) errors.push('missing modelId');
  if (typeof s.queryHash !== 'string' || s.queryHash.length < 8) errors.push('missing queryHash');
  if (typeof s.outputHash !== 'string' || s.outputHash.length < 8) errors.push('missing outputHash');

  const qualityScore = Number(s.qualityScore);
  if (!Number.isFinite(qualityScore) || qualityScore < 0 || qualityScore > 1) errors.push('invalid qualityScore');

  if (errors.length) return { valid: false, errors };

  const querySummary = sanitizeClinicalText(String(s.querySummary || ''), 200);
  const outputSummary = sanitizeClinicalText(String(s.outputSummary || ''), 320);

  return {
    valid: true,
    errors: [],
    sample: {
      id: typeof s.id === 'string' ? s.id : undefined,
      queryHash: String(s.queryHash),
      querySummary,
      modelId,
      role: (s.role as TrainingSample['role']) || 'primary_medical',
      outputHash: String(s.outputHash),
      outputSummary,
      latencyMs: Number.isFinite(Number(s.latencyMs)) ? Number(s.latencyMs) : 0,
      promptTokens: Number.isFinite(Number(s.promptTokens)) ? Number(s.promptTokens) : undefined,
      completionTokens: Number.isFinite(Number(s.completionTokens)) ? Number(s.completionTokens) : undefined,
      success: s.success === true,
      qualityScore,
      flagged: s.flagged === true,
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
      usedInVersion: typeof s.usedInVersion === 'string' ? s.usedInVersion : undefined,
    },
  };
}

function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !STOPWORDS.has(t));
}

/**
 * Derives an improved parameter set for the offline engine from aggregated
 * samples. Only successful, unflagged samples influence the term weights so
 * the fallback is trained toward high-quality clinical output.
 *
 * @param samples   newly accumulated de-identified samples
 * @param previous  the currently active parameter set (for iterative blending)
 */
export function aggregateTrainingSamples(
  samples: TrainingSample[],
  previous: LearnedParameters | null = null
): LearnedParameters {
  const usable = (samples || []).filter(
    (s) => s && s.success && !s.flagged && typeof s.modelId === 'string'
  );

  const perModelTotals: Record<string, { total: number; success: number; latency: number }> = {};
  for (const sample of samples || []) {
    const bucket = (perModelTotals[sample.modelId] ||= { total: 0, success: 0, latency: 0 });
    bucket.total += 1;
    if (sample.success) bucket.success += 1;
    bucket.latency += Number(sample.latencyMs) || 0;
  }

  const modelReliability: Record<string, number> = {};
  const averageLatencyMs: Record<string, number> = {};
  for (const [modelId, bucket] of Object.entries(perModelTotals)) {
    modelReliability[modelId] = bucket.total ? Number((bucket.success / bucket.total).toFixed(4)) : 0;
    averageLatencyMs[modelId] = bucket.total ? Math.round(bucket.latency / bucket.total) : 0;
  }

  const termWeights = new Map<string, number>();
  let qualitySum = 0;
  for (const sample of usable) {
    qualitySum += sample.qualityScore;
    const weight = 1 + sample.qualityScore; // higher-quality outputs contribute more
    for (const token of tokenize(`${sample.querySummary} ${sample.outputSummary}`)) {
      termWeights.set(token, (termWeights.get(token) || 0) + weight);
    }
  }

  const maxWeight = Math.max(1, ...termWeights.values());
  const importantTerms = Array.from(termWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([term, weight]) => ({ term, weight: Number((weight / maxWeight).toFixed(4)) }));

  const averageQuality = usable.length ? qualitySum / usable.length : 0;
  const next: LearnedParameters = {
    importantTerms,
    severityThresholdBias: Number((averageQuality * 0.1 - 0.05).toFixed(4)),
    modelReliability,
    averageLatencyMs,
    sampleCount: usable.length,
  };

  // Iterative refinement: exponentially blend the new signals with the active
  // parameter set so each training run nudges (rather than replaces) the model.
  if (previous && previous.sampleCount > 0) {
    const alpha = 0.6;
    const prevTerms = new Map(previous.importantTerms.map((t) => [t.term, t.weight]));
    for (const term of next.importantTerms) {
      const prev = prevTerms.get(term.term);
      if (prev !== undefined) term.weight = Number((alpha * term.weight + (1 - alpha) * prev).toFixed(4));
    }
    next.severityThresholdBias = Number(
      (alpha * next.severityThresholdBias + (1 - alpha) * previous.severityThresholdBias).toFixed(4)
    );
    next.modelReliability = { ...previous.modelReliability, ...next.modelReliability };
    next.sampleCount = next.sampleCount + previous.sampleCount;
  }

  return next;
}

/** Reliability-weighted score used to prefer dependable models in the plan. */
export function reliabilityScore(parameters: LearnedParameters | null, modelId: string): number {
  if (!parameters) return 0.5;
  return parameters.modelReliability[modelId] ?? 0.5;
}

export function emptyParameters(): LearnedParameters {
  return { ...EMPTY_LEARNED_PARAMETERS };
}

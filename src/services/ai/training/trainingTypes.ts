/**
 * Olmera Healthcare - Continuous Training Pipeline Types
 *
 * Shared shapes for the de-identified training samples collected from every
 * model in the AI Doctor Assistant architecture, and for the versioned
 * parameters produced for the offline `olmera-clinical-research-engine`.
 */

import type { ModelRole } from '../llm/modelCatalog';

export interface TrainingSample {
  id?: string;
  /** SHA-256 digest of the raw query (never the raw text). */
  queryHash: string;
  /** De-identified summary of the clinician query. */
  querySummary: string;
  modelId: string;
  role: ModelRole;
  /** SHA-256 digest of the model output. */
  outputHash: string;
  /** De-identified, condensed model output. */
  outputSummary: string;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  success: boolean;
  /** 0-1 quality score derived from the clinical validation checks. */
  qualityScore: number;
  /** True when the sample carries a safety flag (e.g. emergency triage). */
  flagged: boolean;
  createdAt: string;
  /** Version id of the fallback engine that consumed this sample, if any. */
  usedInVersion?: string;
}

export interface LearnedParameters {
  /** Highest-signal clinical terms with normalised weights (0-1). */
  importantTerms: Array<{ term: string; weight: number }>;
  /** Small additive bias applied to severity classification. */
  severityThresholdBias: number;
  /** Success rate per model id, used for reliability-weighted routing. */
  modelReliability: Record<string, number>;
  /** Average observed latency per model id. */
  averageLatencyMs: Record<string, number>;
  /** Number of samples aggregated into this parameter set. */
  sampleCount: number;
}

export type ModelVersionStatus = 'candidate' | 'active' | 'superseded' | 'rolled_back';

export interface ModelVersion {
  id: string;
  /** Semantic version of the offline engine. */
  version: string;
  parentVersion?: string;
  status: ModelVersionStatus;
  parameters: LearnedParameters;
  metrics: {
    samplesUsed: number;
    averageQuality: number;
    averageLatencyMs: number;
    validationPassRate: number;
  };
  createdAt: string;
  notes: string;
}

export const EMPTY_LEARNED_PARAMETERS: LearnedParameters = {
  importantTerms: [],
  severityThresholdBias: 0,
  modelReliability: {},
  averageLatencyMs: {},
  sampleCount: 0,
};

/** Parses "1.2.3" into parts, defaulting missing segments to 0. */
export function parseSemver(version: string | undefined): [number, number, number] {
  const parts = String(version || '0.0.0')
    .split('.')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/** Minor-bumps a semantic version: "1.2.3" -> "1.3.0". */
export function nextSemver(previous: string | undefined): string {
  const [major, minor] = parseSemver(previous);
  return `${major}.${minor + 1}.0`;
}

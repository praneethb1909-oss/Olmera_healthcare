/**
 * Olmera Healthcare - Training Sample Recorder
 *
 * Fire-and-forget capture of de-identified model outputs and performance data.
 * A capture NEVER blocks a user-facing response: the network call happens in
 * the background and failures are spooled to a local queue for later flush.
 */

import { auth } from '../../../lib/firebase';
import { getOrCreateCsrfToken } from '../../security/securityControls';
import { sha256Digest, deidentifySummary } from '../aiAuditTrail';
import { sanitizeClinicalText } from './trainingAggregation';
import type { ModelRole } from '../llm/modelCatalog';
import type { TrainingSample } from './trainingTypes';

const QUEUE_KEY = 'olmera_training_queue_v1';
const MAX_QUEUE = 200;

export interface TrainingCaptureInput {
  query: string;
  output: string;
  modelId: string;
  role: ModelRole;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  success: boolean;
  qualityScore: number;
  flagged?: boolean;
  versionId?: string;
}

function readQueue(): TrainingSample[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TrainingSample[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(samples: TrainingSample[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(QUEUE_KEY, JSON.stringify(samples.slice(-MAX_QUEUE)));
  } catch {
    // storage full / privacy mode — drop oldest silently
  }
}

export function getQueuedSampleCount(): number {
  return readQueue().length;
}

async function postSample(sample: TrainingSample): Promise<boolean> {
  try {
    const csrfToken = getOrCreateCsrfToken();
    const idToken = auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
    const res = await fetch('/api/ai/training', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify({ action: 'ingest', sample }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Builds, de-identifies and asynchronously records a training sample.
 * Returns immediately — the caller never awaits model training work.
 */
export function captureTrainingSample(input: TrainingCaptureInput): void {
  void (async () => {
    try {
      const [queryHash, outputHash] = await Promise.all([
        sha256Digest(input.query),
        sha256Digest(input.output),
      ]);

      const sample: TrainingSample = {
        queryHash,
        querySummary: sanitizeClinicalText(deidentifySummary(input.query, 200), 200),
        modelId: input.modelId,
        role: input.role,
        outputHash,
        outputSummary: sanitizeClinicalText(deidentifySummary(input.output, 320), 320),
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        promptTokens: input.promptTokens,
        completionTokens: input.completionTokens,
        success: input.success,
        qualityScore: Math.min(1, Math.max(0, input.qualityScore)),
        flagged: input.flagged === true,
        createdAt: new Date().toISOString(),
        usedInVersion: input.versionId,
      };

      const delivered = await postSample(sample);
      if (!delivered) writeQueue([...readQueue(), sample]);
    } catch {
      // never surface training errors to the user-facing flow
    }
  })();
}

/** Re-attempts delivery of locally spooled samples. Returns the flushed count. */
export async function flushTrainingQueue(): Promise<number> {
  const queued = readQueue();
  if (queued.length === 0) return 0;

  const remaining: TrainingSample[] = [];
  let flushed = 0;
  for (const sample of queued) {
    const ok = await postSample(sample);
    if (ok) flushed += 1;
    else remaining.push(sample);
  }
  writeQueue(remaining);
  return flushed;
}

/**
 * Olmera Healthcare - Continuous Training Pipeline (client orchestration)
 *
 * Drives the asynchronous, non-blocking improvement loop for the offline
 * `olmera-clinical-research-engine`. Training runs are requested separately
 * from user queries, keep version control for every iteration, and fall back
 * to a local aggregation when the backend is unavailable so the loop still
 * works in offline/development modes.
 */

import { auth, db } from '../../../lib/firebase';
import { collection, getDocs, limit as limitTo, orderBy, query as fsQuery } from 'firebase/firestore';
import { getOrCreateCsrfToken } from '../../security/securityControls';
import { aggregateTrainingSamples } from './trainingAggregation';
import { flushTrainingQueue, getQueuedSampleCount } from './trainingRecorder';
import {
  EMPTY_LEARNED_PARAMETERS,
  nextSemver,
  type LearnedParameters,
  type ModelVersion,
} from './trainingTypes';

const ACTIVE_PARAMS_KEY = 'olmera_active_params_v1';
const RUN_FLAG_KEY = 'olmera_training_run_session_v1';
const AUTO_RUN_THRESHOLD = 25;

async function authedPost(body: Record<string, unknown>): Promise<Response | null> {
  try {
    const csrfToken = getOrCreateCsrfToken();
    const idToken = auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
    return await fetch('/api/ai/training', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    return null;
  }
}

/**
 * Requests a new training run. The backend aggregates accumulated de-identified
 * samples and produces a new candidate version of the offline engine.
 */
export async function requestTrainingRun(): Promise<ModelVersion | null> {
  await flushTrainingQueue().catch(() => 0);
  const res = await authedPost({ action: 'run' });
  if (res?.ok) {
    const data = await res.json().catch(() => null);
    if (data?.version) return data.version as ModelVersion;
  }
  // Offline fallback: derive a candidate version from locally spooled samples.
  return buildLocalCandidateVersion();
}

function readActiveParameters(): LearnedParameters | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ACTIVE_PARAMS_KEY);
    return raw ? (JSON.parse(raw) as LearnedParameters) : null;
  } catch {
    return null;
  }
}

/** Applies an activated parameter set to the local offline engine. */
export function applyActiveParameters(parameters: LearnedParameters | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!parameters) {
      localStorage.removeItem(ACTIVE_PARAMS_KEY);
      return;
    }
    localStorage.setItem(ACTIVE_PARAMS_KEY, JSON.stringify(parameters));
  } catch {
    // ignore
  }
}

/** Parameters currently active for the offline engine (used at query time). */
export function getActiveParameters(): LearnedParameters {
  return readActiveParameters() || EMPTY_LEARNED_PARAMETERS;
}

export async function listModelVersions(maxCount = 20): Promise<ModelVersion[]> {
  const remote = await authedPost({ action: 'list', limit: maxCount });
  if (remote?.ok) {
    const data = await remote.json().catch(() => null);
    if (Array.isArray(data?.versions)) return data.versions as ModelVersion[];
  }
  // Direct Firestore read (doctor/admin only) as a secondary path.
  try {
    if (db) {
      const snap = await getDocs(
        fsQuery(collection(db, 'ai_model_versions'), orderBy('createdAt', 'desc'), limitTo(maxCount))
      );
      const versions = snap.docs.map((d) => d.data() as ModelVersion);
      if (versions.length) return versions;
    }
  } catch {
    // rules / offline
  }
  return readLocalVersions();
}

export async function activateModelVersion(versionId: string): Promise<ModelVersion | null> {
  const res = await authedPost({ action: 'activate', versionId });
  if (res?.ok) {
    const data = await res.json().catch(() => null);
    if (data?.version) {
      applyActiveParameters((data.version as ModelVersion).parameters);
      return data.version as ModelVersion;
    }
  }
  const local = readLocalVersions().find((v) => v.id === versionId) || null;
  if (local) {
    applyActiveParameters(local.parameters);
    writeLocalVersions(readLocalVersions().map((v) => ({ ...v, status: v.id === versionId ? 'active' : 'superseded' })));
  }
  return local;
}

const LOCAL_VERSIONS_KEY = 'olmera_model_versions_v1';

function readLocalVersions(): ModelVersion[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOCAL_VERSIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as ModelVersion[]) : [];
  } catch {
    return [];
  }
}

function writeLocalVersions(versions: ModelVersion[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOCAL_VERSIONS_KEY, JSON.stringify(versions.slice(0, 20)));
  } catch {
    // ignore
  }
}

/** Offline aggregation used when the backend endpoint is unreachable. */
function buildLocalCandidateVersion(): ModelVersion | null {
  const queued = readQueued();
  if (queued.length === 0) return null;
  const versions = readLocalVersions();
  const active = versions.find((v) => v.status === 'active');
  const latest = versions[0];
  const parent = active || latest;

  const parameters = aggregateTrainingSamples(queued, parent?.parameters || null);
  const version: ModelVersion = {
    id: `ver-local-${Date.now()}`,
    version: nextSemver(parent?.version),
    parentVersion: parent?.version,
    status: 'candidate',
    parameters,
    metrics: {
      samplesUsed: parameters.sampleCount,
      averageQuality: queued.reduce((acc, s) => acc + (s.qualityScore || 0), 0) / queued.length,
      averageLatencyMs: Math.round(queued.reduce((acc, s) => acc + (s.latencyMs || 0), 0) / queued.length),
      validationPassRate: queued.filter((s) => s.success).length / queued.length,
    },
    createdAt: new Date().toISOString(),
    notes: 'Candidate generated offline from locally spooled de-identified samples.',
  };
  writeLocalVersions([version, ...versions]);
  return version;
}

function readQueued() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem('olmera_training_queue_v1');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Kicks off a training run at most once per browser session once enough
 * samples have accumulated. Called opportunistically after a query completes;
 * it is intentionally not awaited by the caller.
 */
export function maybeTriggerTrainingRun(): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (sessionStorage.getItem(RUN_FLAG_KEY) === 'done') return;
    if (getQueuedSampleCount() < AUTO_RUN_THRESHOLD) return;
    sessionStorage.setItem(RUN_FLAG_KEY, 'done');
  } catch {
    return;
  }
  void requestTrainingRun().catch(() => null);
}

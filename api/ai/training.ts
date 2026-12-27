/**
 * Olmera Healthcare - Continuous Training Endpoint (Vercel Serverless Function)
 *
 * Backend half of the AI Doctor Assistant continuous training pipeline. It
 * ingests de-identified samples aggregated from the Primary Medical LLM and all
 * supporting multimodal/general/predictive models, then asynchronously derives
 * a new versioned parameter set for the offline `olmera-clinical-research-engine`.
 *
 * Security mirrors /api/llm: explicit CORS allowlist, CSRF double-submit
 * verification, Firebase ID-token verification, distributed rate limiting and
 * sanitized errors. All clinical data is de-identified and validated before it
 * is persisted; model iterations are version-controlled in `ai_model_versions`.
 */

import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import {
  buildAllowedOrigins,
  checkPersistentRateLimit,
  getFirebaseAdminApp,
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  verifyFirebaseIdTokenLocally,
} from '../llm.js';
import {
  aggregateTrainingSamples,
  validateTrainingSample,
} from '../../src/services/ai/training/trainingAggregation.js';
import { nextSemver, type ModelVersion, type TrainingSample } from '../../src/services/ai/training/trainingTypes.js';

const SAMPLES_COLLECTION = 'ai_training_samples';
const VERSIONS_COLLECTION = 'ai_model_versions';
const MAX_SAMPLES_PER_RUN = 500;

function getDb() {
  return getFirestore(getFirebaseAdminApp());
}

async function ingestSample(sample: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const validation = validateTrainingSample(sample);
  if (!validation.valid || !validation.sample) {
    return { status: 400, body: { ok: false, errors: validation.errors } };
  }
  const db = getDb();
  const ref = await db.collection(SAMPLES_COLLECTION).add({
    ...validation.sample,
    ingestedAt: FieldValue.serverTimestamp(),
  });
  return { status: 200, body: { ok: true, id: ref.id } };
}

async function runTraining(): Promise<{ status: number; body: Record<string, unknown> }> {
  const db = getDb();

  // Only newly accumulated samples feed this iteration (version control-safe).
  const samplesSnap = await db
    .collection(SAMPLES_COLLECTION)
    .where('usedInVersion', '==', null)
    .limit(MAX_SAMPLES_PER_RUN)
    .get();
  const samples = samplesSnap.docs.map((d) => d.data() as TrainingSample);

  // Parent = the most recent version, so iterations chain together.
  const versionsSnap = await db
    .collection(VERSIONS_COLLECTION)
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();
  const parent = versionsSnap.empty ? null : (versionsSnap.docs[0].data() as ModelVersion);

  const parameters = aggregateTrainingSamples(samples, parent?.parameters || null);
  const successCount = samples.filter((s) => s.success).length;
  const version: ModelVersion = {
    id: `ver-${Date.now()}`,
    version: nextSemver(parent?.version),
    parentVersion: parent?.version,
    status: 'candidate',
    parameters,
    metrics: {
      samplesUsed: samples.length,
      averageQuality: samples.length
        ? samples.reduce((acc, s) => acc + (Number(s.qualityScore) || 0), 0) / samples.length
        : 0,
      averageLatencyMs: samples.length
        ? Math.round(samples.reduce((acc, s) => acc + (Number(s.latencyMs) || 0), 0) / samples.length)
        : 0,
      validationPassRate: samples.length ? successCount / samples.length : 0,
    },
    createdAt: new Date().toISOString(),
    notes: `Aggregated ${samples.length} de-identified samples from the model fleet.`,
  };

  await db.collection(VERSIONS_COLLECTION).doc(version.id).set(version);

  // Mark the consumed samples so they are never re-aggregated.
  if (samplesSnap.size > 0) {
    const batch = db.batch();
    samplesSnap.docs.forEach((doc) => batch.update(doc.ref, { usedInVersion: version.id }));
    await batch.commit();
  }

  return { status: 200, body: { ok: true, version } };
}

async function listVersions(maxCount: number): Promise<{ status: number; body: Record<string, unknown> }> {
  const snap = await getDb()
    .collection(VERSIONS_COLLECTION)
    .orderBy('createdAt', 'desc')
    .limit(Math.min(50, Math.max(1, maxCount)))
    .get();
  return { status: 200, body: { ok: true, versions: snap.docs.map((d) => d.data()) } };
}

async function activateVersion(versionId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!versionId) return { status: 400, body: { ok: false, error: 'versionId is required.' } };
  const db = getDb();
  const ref = db.collection(VERSIONS_COLLECTION).doc(versionId);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { ok: false, error: 'Version not found.' } };

  const batch = db.batch();
  const currentlyActive = await db.collection(VERSIONS_COLLECTION).where('status', '==', 'active').get();
  currentlyActive.docs.forEach((doc) => batch.update(doc.ref, { status: 'superseded' }));
  batch.update(ref, { status: 'active', activatedAt: new Date().toISOString() });
  await batch.commit();

  const updated = await ref.get();
  return { status: 200, body: { ok: true, version: updated.data() } };
}

export default async function handler(req: any, res: any) {
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  const originPermitted = isOriginAllowed(origin, buildAllowedOrigins());

  if (origin && !originPermitted) {
    return res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
  }
  if (originPermitted) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const csrfCheck = validateDoubleSubmitCsrf(req);
  if (!csrfCheck.valid) {
    return res.status(403).json({ error: csrfCheck.error || 'Missing or invalid CSRF token.' });
  }

  const firebaseApiKey = process.env.VITE_FIREBASE_API_KEY;
  if (firebaseApiKey && !firebaseApiKey.includes('Demo') && !firebaseApiKey.includes('placeholder')) {
    const authHeader = String(req.headers?.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) return res.status(401).json({ error: 'Authentication required.' });
    try {
      const verified = await verifyFirebaseIdTokenLocally(idToken);
      if (!verified) return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    } catch (err: any) {
      console.error('[api/ai/training] token verification failed:', err?.code || err?.message || err);
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'ai_training');
    if (rateStatus.limited) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please wait before retrying.' });
    }
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  let body: Record<string, unknown>;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as Record<string, unknown>) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid request body: malformed JSON.' });
  }

  try {
    const action = typeof body.action === 'string' ? body.action : '';
    let result: { status: number; body: Record<string, unknown> };

    switch (action) {
      case 'ingest':
        result = await ingestSample(body.sample);
        break;
      case 'run':
        result = await runTraining();
        break;
      case 'list':
        result = await listVersions(Number(body.limit) || 20);
        break;
      case 'activate':
        result = await activateVersion(String(body.versionId || ''));
        break;
      default:
        result = { status: 400, body: { ok: false, error: 'Unknown action.' } };
    }

    return res.status(result.status).json(result.body);
  } catch (err: any) {
    console.error('[api/ai/training] handler error:', err?.message || err);
    return res.status(503).json({ error: 'Training service unavailable.' });
  }
}

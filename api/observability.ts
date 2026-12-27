/**
 * Olmera Healthcare - LangSmith Observability & Prompt API (Vercel Serverless)
 *
 * Exposes authenticated, PHI-scrubbed observability endpoints for:
 * - health: LangSmith exporter status & active project metadata
 * - traces: Recent distributed trace summaries or a single trace tree
 * - metrics: p50/p95/p99 latency, error rate, token & cost rollups
 * - prompts: List active/versioned clinical prompts or register a new version
 * - evaluate: Score a stored run against latency/citation/safety/schema/PII evaluators
 * - ingest: Record a sanitized client-side span safely (no API key exposed to browsers)
 */

import {
  isOriginAllowed,
  checkPersistentRateLimit,
  validateDoubleSubmitCsrf,
  verifyFirebaseIdTokenLocally,
} from './llm.js';
import {
  langsmithService,
  scrubPhiForTelemetry,
  type LangSmithRunType,
} from '../src/services/ai/observability/langsmithService.js';

const ALLOWED_RUN_TYPES = new Set<LangSmithRunType>([
  'chain',
  'llm',
  'tool',
  'retriever',
  'agent',
  'parser',
  'prompt',
]);

export default async function handler(req: any, res: any) {
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  const originPermitted = isOriginAllowed(origin);

  if (origin && !originPermitted) {
    return res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
  }
  if (originPermitted) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Require CSRF double-submit verification on mutating requests
  if (req.method === 'POST') {
    const csrf = validateDoubleSubmitCsrf(req);
    if (!csrf.valid) {
      return res.status(403).json({ error: csrf.error || 'Missing or invalid CSRF token.' });
    }
  }

  // Require Firebase ID token when Firebase is configured
  const firebaseApiKey = process.env.VITE_FIREBASE_API_KEY;
  if (firebaseApiKey && !firebaseApiKey.includes('Demo') && !firebaseApiKey.includes('placeholder')) {
    const authHeader = String(req.headers?.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    try {
      const verified = await verifyFirebaseIdTokenLocally(idToken);
      if (!verified) {
        return res.status(401).json({ error: 'Invalid or expired authentication token.' });
      }
    } catch {
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  }

  // Rate limit per client IP
  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rate = await checkPersistentRateLimit(clientIp, 'observability');
    if (rate.limited) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please wait before retrying.' });
    }
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  const body =
    req.method === 'POST'
      ? typeof req.body === 'string'
        ? (() => {
            try {
              return JSON.parse(req.body);
            } catch {
              return {};
            }
          })()
        : req.body || {}
      : {};

  const action = String(req.query?.action || body.action || 'health').trim().toLowerCase();

  try {
    switch (action) {
      case 'health':
        return res.status(200).json({
          ok: true,
          langsmith: langsmithService.getConfig(),
          metrics: langsmithService.getPerformanceMetrics(),
        });

      case 'metrics':
        return res.status(200).json({
          ok: true,
          metrics: langsmithService.getPerformanceMetrics(),
        });

      case 'traces': {
        const traceId = typeof req.query?.traceId === 'string' ? req.query.traceId.trim() : '';
        if (traceId) {
          return res.status(200).json({
            ok: true,
            traceId,
            spans: langsmithService.getTraceTree(traceId),
          });
        }
        const limit = Number(req.query?.limit || body.limit || 25);
        return res.status(200).json({
          ok: true,
          traces: langsmithService.listTraces(Number.isFinite(limit) ? limit : 25),
          failedRuns: langsmithService.inspectFailedRuns(10),
        });
      }

      case 'prompts': {
        if (req.method === 'GET') {
          return res.status(200).json({
            ok: true,
            prompts: langsmithService.listPrompts(),
          });
        }
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const version = typeof body.version === 'string' ? body.version.trim() : '';
        const template = typeof body.template === 'string' ? body.template : '';
        if (!name || !version || !template) {
          return res.status(400).json({ error: 'name, version, and template are required.' });
        }
        const saved = langsmithService.registerPrompt({
          name,
          version,
          template,
          description: typeof body.description === 'string' ? body.description : undefined,
          owner: typeof body.owner === 'string' ? body.owner : undefined,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
          status: body.status === 'draft' || body.status === 'archived' ? body.status : 'active',
        });
        return res.status(201).json({ ok: true, prompt: saved });
      }

      case 'evaluate': {
        if (req.method !== 'POST') {
          return res.status(405).json({ error: 'POST required for evaluation.' });
        }
        const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
        const replay = langsmithService.replayRunSpec(runId);
        if (!replay) {
          return res.status(404).json({ error: 'Run not found in observability buffer.' });
        }
        const tree = langsmithService.getTraceTree(replay.traceId);
        const run = tree.find((s) => s.id === runId);
        if (!run) {
          return res.status(404).json({ error: 'Run not found.' });
        }
        const report = langsmithService.evaluateRun(run, body.expectations || {});
        return res.status(200).json({ ok: true, evaluation: report });
      }

      case 'ingest': {
        if (req.method !== 'POST') {
          return res.status(405).json({ error: 'POST required for span ingest.' });
        }
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
        const rawType = String(body.runType || 'chain') as LangSmithRunType;
        if (!name || !ALLOWED_RUN_TYPES.has(rawType)) {
          return res.status(400).json({ error: 'Valid name and runType are required.' });
        }
        const run = langsmithService.startRun({
          name,
          runType: rawType,
          traceId: typeof body.traceId === 'string' ? body.traceId : undefined,
          parentRunId: typeof body.parentRunId === 'string' ? body.parentRunId : undefined,
          tags: Array.isArray(body.tags) ? body.tags.map(String).slice(0, 12) : ['client'],
          inputs: scrubPhiForTelemetry((body.inputs as Record<string, unknown>) || {}),
          metadata: scrubPhiForTelemetry((body.metadata as Record<string, unknown>) || {}),
        });
        langsmithService.endRun(run.id, {
          outputs: body.outputs ? scrubPhiForTelemetry(body.outputs as Record<string, unknown>) : undefined,
          error: typeof body.error === 'string' ? body.error : undefined,
          tokens: body.tokens,
          estimatedCostUsd: typeof body.estimatedCostUsd === 'number' ? body.estimatedCostUsd : undefined,
        });
        return res.status(201).json({ ok: true, runId: run.id, traceId: run.traceId });
      }

      default:
        return res.status(400).json({ error: `Unsupported observability action: ${action}` });
    }
  } catch (err) {
    console.error('[api/observability] error:', err);
    return res.status(500).json({ error: 'Internal observability error.' });
  }
}

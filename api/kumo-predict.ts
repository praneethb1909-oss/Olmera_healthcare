/**
 * Olmera Healthcare - Server-Side NVIDIA Kumo Relational Prediction Endpoint
 * (POST /api/kumo-predict)
 *
 * Calls NVIDIA's `nvidia/kumo-relational` structured-data prediction API using
 * server-side credentials (NVIDIA_KUMO_API_KEY / NVIDIA_KUMO_ENDPOINT).
 * Enforces explicit CORS allowlist, double-submit CSRF, distributed rate limiting,
 * and Firebase ID token verification.
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from './llm.js';

const DEFAULT_KUMO_ENDPOINT =
  'https://ai.api.nvidia.com/v1/structured-data/nvidia/kumo-relational/predictions';

export const KUMO_REQUEST_TIMEOUT_MS = 30_000;

export async function callKumoUpstream(params: {
  endpoint: string;
  apiKey: string;
  payload: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data?: unknown; timedOut?: boolean; error?: string }> {
  const timeoutMs = params.timeoutMs ?? KUMO_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const upstream = await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(params.payload),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return {
        ok: false,
        status: 502,
        error: `Upstream Kumo Relational service returned ${upstream.status}.`,
      };
    }

    const data = await upstream.json();
    return { ok: true, status: 200, data };
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return {
        ok: false,
        status: 504,
        timedOut: true,
        error: `Upstream Kumo Relational request timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'Internal server error calling Kumo Relational API.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req: any, res: any) {
  const origin = String(req.headers?.origin || '');
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (origin && !isOriginAllowed(origin)) return res.status(403).json({ error: 'Origin not allowed.' });

  const csrf = validateDoubleSubmitCsrf(req);
  if (!csrf.valid) return res.status(403).json({ error: csrf.error || 'CSRF validation failed.' });

  const authHeader = String(req.headers?.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) return res.status(401).json({ error: 'Authentication required.' });

  try {
    const verified = await verifyFirebaseIdTokenLocally(idToken);
    if (!verified) return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'kumo');
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  const apiKey = process.env.NVIDIA_KUMO_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'NVIDIA Kumo Relational API key not configured on server.' });
  }

  let body: Record<string, unknown>;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as Record<string, unknown>) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  if (!body.task || !body.schema || !body.context || !body.predict) {
    return res.status(400).json({
      error: 'Missing required Kumo Relational fields: task, schema, context, and predict.',
    });
  }

  const endpoint = process.env.NVIDIA_KUMO_ENDPOINT || DEFAULT_KUMO_ENDPOINT;
  const payload = {
    model: 'kumo-relational',
    ...body,
  };

  const result = await callKumoUpstream({ endpoint, apiKey, payload });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.status(200).json(result.data);
}

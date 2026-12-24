/**
 * Olmera Healthcare - Consolidated Server-Side Interoperability Endpoint
 *
 * Serves both:
 * - POST /api/mcp (via vercel.json rewrite ?target=mcp)
 * - POST /api/fhir (via vercel.json rewrite ?target=fhir)
 *
 * Preserves identical CORS, double-submit CSRF, Firebase ID token verification,
 * per-service distributed rate-limit buckets, validation, and response formats.
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from './llm.js';
import { mcpBridge, MCPJsonRpcRequest } from '../src/services/ai/mcp/mcpIntegration.js';
import { fhirSyncEngine, FHIRVersion, OlmeraClinicalRecord } from '../src/services/clinical/fhirSyncEngine.js';

function resolveIntegrationTarget(req: any): 'mcp' | 'fhir' | null {
  const queryTarget = String(req.query?.target || '').toLowerCase();
  if (queryTarget === 'mcp' || queryTarget === 'fhir') return queryTarget;
  const url = String(req.url || '').toLowerCase();
  if (url.includes('/api/mcp')) return 'mcp';
  if (url.includes('/api/fhir')) return 'fhir';
  return null;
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
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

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

  const target = resolveIntegrationTarget(req);
  if (!target) {
    return res.status(404).json({ error: 'Unknown integration target. Expected mcp or fhir.' });
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, target);
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  if (target === 'mcp') {
    let body: MCPJsonRpcRequest;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as MCPJsonRpcRequest);
    } catch {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: malformed JSON.' },
      });
    }

    const response = await mcpBridge.handleRequest(body);
    return res.status(response.error ? 400 : 200).json(response);
  }

  // target === 'fhir'
  let body: Record<string, any>;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  const action = String(body.action || 'validate');
  const version: FHIRVersion = body.fhirVersion === 'R5' ? 'R5' : 'R4';

  try {
    if (action === 'export') {
      const record = body.record as OlmeraClinicalRecord;
      if (!record?.patientId) {
        return res.status(400).json({ error: 'Missing required record.patientId.' });
      }
      const bundle = fhirSyncEngine.exportToFHIR(record, version);
      const validation = fhirSyncEngine.validateStrict(bundle, version);
      return res.status(200).json({ bundle, validation });
    }

    if (action === 'import') {
      const record = fhirSyncEngine.importFromFHIR(body.bundle);
      return res.status(200).json({ record });
    }

    if (action === 'push_remote') {
      const baseUrl = process.env.FHIR_SERVER_BASE_URL;
      const bearerToken = process.env.FHIR_SERVER_BEARER_TOKEN;
      if (!baseUrl || !bearerToken) {
        return res.status(503).json({
          error: 'External FHIR server not configured (set FHIR_SERVER_BASE_URL and FHIR_SERVER_BEARER_TOKEN).',
        });
      }
      const result = await fhirSyncEngine.pushBundleToRemoteFHIR({
        baseUrl,
        bearerToken,
        bundle: body.bundle,
        fhirVersion: version,
      });
      return res.status(result.ok ? 200 : result.status).json(result);
    }

    const validation = fhirSyncEngine.validateStrict(body.bundle, version);
    return res.status(200).json(validation);
  } catch (err: any) {
    return res.status(400).json({ error: err?.message || 'FHIR processing error.' });
  }
}

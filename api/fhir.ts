/**
 * Olmera Healthcare - Server-Side HL7 FHIR R4/R5 Interoperability Endpoint (POST /api/fhir)
 *
 * Security & Compliance:
 * - Enforces explicit CORS allowlist, double-submit CSRF, distributed rate limiting,
 *   and Firebase ID token verification.
 * - Supports strict FHIR Bundle validation, bidirectional conversion, and optional
 *   proxied exchange with a configured external FHIR R4/R5 server (FHIR_SERVER_BASE_URL).
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from './llm.js';
import { fhirSyncEngine, FHIRVersion, OlmeraClinicalRecord } from '../src/services/clinical/fhirSyncEngine.js';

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
    const rateStatus = await checkPersistentRateLimit(clientIp, 'fhir');
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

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

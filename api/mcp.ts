/**
 * Olmera Healthcare - Server-Side Model Context Protocol (MCP) Endpoint (POST /api/mcp)
 *
 * Exposes Olmera's MCP JSON-RPC 2.0 bridge (16 healthcare tools, context serialization
 * with SHA-256 verification, and versioned healthcare contexts) behind Firebase ID token
 * authentication, CORS allowlist, double-submit CSRF, and distributed rate limiting.
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from './llm.js';
import { mcpBridge, MCPJsonRpcRequest } from '../src/services/ai/mcp/mcpIntegration.js';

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
    const rateStatus = await checkPersistentRateLimit(clientIp, 'mcp');
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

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

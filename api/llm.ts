/**
 * Olmera Healthcare - Server-Side LLM Proxy (Vercel Serverless Function)
 *
 * Keeps all AI provider API keys strictly server-side in process.env.
 * Enforces explicit CORS allowlist (no wildcard/regex patterns), persistent
 * distributed rate limiting (Upstash/Vercel KV Redis or Firestore), CSRF header
 * checks, local Firebase Admin JWT verification, input validation, and sanitized errors.
 */

import { getApps, getApp, initializeApp, cert, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const PRODUCTION_ORIGINS = [
  'https://olmera.health',
  'https://www.olmera.health',
  'https://olmerahealthcare.com',
  'https://www.olmerahealthcare.com',
  'https://olmera-healthcare.vercel.app',
  'http://localhost:5173',
  'http://localhost:4173',
];

export function buildAllowedOrigins(): Set<string> {
  const origins = new Set<string>(PRODUCTION_ORIGINS);

  const explicitPreviews = (process.env.ALLOWED_PREVIEW_ORIGINS || '')
    .split(',')
    .map(o => o.trim())
    .filter(o => o.startsWith('https://') && !o.includes('*'));
  for (const previewOrigin of explicitPreviews) {
    origins.add(previewOrigin);
  }

  if (process.env.VERCEL_URL && !process.env.VERCEL_URL.includes('*')) {
    origins.add(`https://${process.env.VERCEL_URL.trim()}`);
  }

  return origins;
}

export function isOriginAllowed(origin: string, allowedOrigins = buildAllowedOrigins()): boolean {
  if (!origin) return false;
  if (allowedOrigins.has(origin)) return true;
  if (
    process.env.NODE_ENV !== 'production' &&
    !process.env.VERCEL &&
    /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
  ) {
    return true;
  }
  return false;
}

export interface PersistentRateLimitStore {
  incrementAndCount(key: string, windowMs: number): Promise<number>;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQS = 20;

/**
 * Distributed Upstash / Vercel KV Redis REST rate-limit store.
 */
class RedisRestRateLimitStore implements PersistentRateLimitStore {
  constructor(private readonly url: string, private readonly token: string) {}

  async incrementAndCount(key: string, windowMs: number): Promise<number> {
    const pipelineUrl = `${this.url.replace(/\/$/, '')}/pipeline`;
    const response = await fetch(pipelineUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', key],
        ['PEXPIRE', key, String(windowMs), 'NX'],
      ]),
    });

    if (!response.ok) {
      throw new Error(`Redis rate-limit store failed with status ${response.status}`);
    }

    const payload = (await response.json()) as Array<{ result?: number }>;
    const count = Number(payload?.[0]?.result ?? 0);
    return count;
  }
}

/**
 * Persistent Firestore Admin SDK rate-limit store (shared across all serverless instances).
 * Uses Firebase Admin SDK (`FieldValue.increment(1)`) so it operates with server privileges
 * without needing public write access to `rate_limits` in `firestore.rules`.
 */
class FirestoreAdminRateLimitStore implements PersistentRateLimitStore {
  async incrementAndCount(key: string, windowMs: number): Promise<number> {
    const docId = key.replace(/[^a-zA-Z0-9_-]/g, '_');
    const db = getFirestore(getFirebaseAdminApp());
    const docRef = db.collection('rate_limits').doc(docId);
    const expireAt = new Date(Date.now() + windowMs);

    const nextCount = await db.runTransaction(async tx => {
      const snap = await tx.get(docRef);
      const data = snap.exists ? snap.data() : undefined;
      const prevExpire = data?.expireAt?.toDate ? data.expireAt.toDate().getTime() : 0;
      // A missing/unparseable expireAt (0) is treated as expired so the window is
      // (re)initialised; otherwise the fixed window ends when expireAt is reached.
      const isExpired = !snap.exists || prevExpire <= Date.now();
      const next = isExpired ? 1 : Number(data?.count || 0) + 1;

      if (isExpired) {
        // Only (re)initialisation moves expireAt forward — this preserves
        // fixed-window semantics instead of sliding the window on every request.
        tx.set(docRef, {
          count: 1,
          expireAt,
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        // Increment within the existing window; expireAt is intentionally untouched.
        tx.set(
          docRef,
          {
            count: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      return next;
    });

    return nextCount;
  }
}

const devMemoryBuckets = new Map<string, { count: number; expiresAt: number }>();

class DevInMemoryRateLimitStore implements PersistentRateLimitStore {
  async incrementAndCount(key: string, windowMs: number): Promise<number> {
    const now = Date.now();
    const existing = devMemoryBuckets.get(key);
    if (!existing || existing.expiresAt <= now) {
      devMemoryBuckets.set(key, { count: 1, expiresAt: now + windowMs });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }
}

function hasFirebaseAdminCredentials(): boolean {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId || projectId === 'your-project-id') return false;
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
}

/**
 * Production / serverless runtime detection.
 *
 * In-memory rate-limit buckets are scoped to a single serverless instance, so in
 * production they are effectively unenforceable: an attacker bypasses them simply
 * by distributing requests across workers. Production must therefore fail closed
 * whenever no shared store is available.
 */
export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

function resolvePersistentRateLimitStore(): PersistentRateLimitStore | null {
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (redisUrl && redisToken) {
    return new RedisRestRateLimitStore(redisUrl, redisToken);
  }

  if (hasFirebaseAdminCredentials() || getApps().length > 0) {
    return new FirestoreAdminRateLimitStore();
  }

  if (isProductionRuntime()) {
    // Fail closed: no distributed store is configured, so we cannot enforce a
    // correct global limit. Returning null makes callers reject the request.
    console.error(
      '[rate-limit] No distributed rate-limit store configured in production. ' +
        'Set UPSTASH_REDIS_REST_URL/TOKEN (or KV_REST_API_*) or Firebase Admin credentials. Failing closed.'
    );
    return null;
  }

  // Local development only: graceful in-memory fallback when neither Redis nor
  // Firebase Admin credentials are configured.
  return new DevInMemoryRateLimitStore();
}

export async function checkPersistentRateLimit(
  ip: string,
  service = 'llm',
  store: PersistentRateLimitStore | null = resolvePersistentRateLimitStore(),
  maxReqs = RATE_LIMIT_MAX_REQS,
  windowMs = RATE_LIMIT_WINDOW_MS
): Promise<{ limited: boolean; count: number }> {
  // Fail closed: without a shared store there is no correct global limit to enforce.
  if (!store) {
    return { limited: true, count: maxReqs + 1 };
  }

  const bucketSlot = Math.floor(Date.now() / windowMs);
  const safeService = String(service || 'llm').replace(/[^a-zA-Z0-9_-]/g, '_');
  const key = `olmera:rl:${safeService}:${ip}:${bucketSlot}`;
  try {
    const count = await store.incrementAndCount(key, windowMs);
    return { limited: count > maxReqs, count };
  } catch (err) {
    if (store instanceof DevInMemoryRateLimitStore) {
      throw err;
    }
    if (isProductionRuntime()) {
      // Fail closed: a transient distributed-store outage must not silently
      // downgrade production to bypassable per-instance limits.
      console.error('[rate-limit] Distributed store unavailable in production; failing closed:', err);
      return { limited: true, count: maxReqs + 1 };
    }
    // Local development only: degrade to in-memory when the distributed store
    // fails transiently.
    console.warn('[rate-limit] Distributed store unavailable, falling back to in-memory (dev only):', err);
    const count = await new DevInMemoryRateLimitStore().incrementAndCount(key, windowMs);
    return { limited: count > maxReqs, count };
  }
}

/**
 * Validates the CSRF double-submit cookie pattern (`X-CSRF-Token` header vs `olmera_csrf` cookie)
 * using constant-time comparison to prevent timing attacks.
 */
export function validateDoubleSubmitCsrf(req: any): { valid: boolean; error?: string } {
  const csrfHeader = req.headers?.['x-csrf-token'];
  if (!csrfHeader || typeof csrfHeader !== 'string' || csrfHeader.length < 24) {
    return { valid: false, error: 'Missing or invalid CSRF token.' };
  }

  const rawCookies = typeof req.headers?.cookie === 'string' ? req.headers.cookie : '';
  const csrfCookie = rawCookies
    .split(';')
    .map((c: string) => c.trim())
    .find((c: string) => c.startsWith('olmera_csrf='))
    ?.slice('olmera_csrf='.length) ?? '';

  if (!csrfCookie || csrfHeader.length !== csrfCookie.length) {
    return { valid: false, error: 'Invalid CSRF token.' };
  }

  let diff = 0;
  for (let i = 0; i < csrfHeader.length; i++) {
    diff |= csrfHeader.charCodeAt(i) ^ csrfCookie.charCodeAt(i);
  }
  if (diff !== 0) {
    return { valid: false, error: 'CSRF token mismatch.' };
  }

  return { valid: true };
}

export function getFirebaseAdminApp(): App {
  if (getApps().length > 0) return getApp();

  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId || projectId === 'your-project-id') {
    throw new Error('Firebase projectId not configured.');
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (serviceAccountJson) {
    return initializeApp({ credential: cert(JSON.parse(serviceAccountJson)), projectId });
  }
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (clientEmail && privateKey) {
    return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }), projectId });
  }
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
    throw new Error(
      'Firebase Admin service account credentials (FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) are required in production.'
    );
  }
  return initializeApp({ projectId });
}

function getFirebaseAdminAuth() {
  return getAuth(getFirebaseAdminApp());
}

/**
 * Verifies a Firebase ID token locally via Firebase Admin SDK (`verifyIdToken()`),
 * validating cryptographic JWT signature, issuer, audience, and expiry without
 * making a per-request `/accounts:lookup` round-trip to Google servers.
 */
export async function verifyFirebaseIdTokenLocally(
  idToken: string
): Promise<{ uid: string; email?: string } | null> {
  if (!idToken || typeof idToken !== 'string' || idToken.split('.').length !== 3) {
    return null;
  }
  const decoded = await getFirebaseAdminAuth().verifyIdToken(idToken);
  if (!decoded?.uid) return null;
  return { uid: decoded.uid, email: decoded.email };
}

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
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // CSRF Double-Submit Cookie Verification (constant-time comparison)
  const csrfCheck = validateDoubleSubmitCsrf(req);
  if (!csrfCheck.valid) {
    return res.status(403).json({ error: csrfCheck.error || 'Missing or invalid CSRF token.' });
  }

  // Require authenticated Firebase ID token (verified cryptographically via Firebase Admin verifyIdToken)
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
    } catch (err: any) {
      console.error('[api/llm] Firebase ID token verification failed:', err?.code || err?.message || err);
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  }

  // Persistent Distributed Rate Limiting
  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'llm');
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
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const systemInstruction =
      typeof body.systemInstruction === 'string' ? body.systemInstruction.trim().slice(0, 2000) : undefined;
    const provider = typeof body.provider === 'string' ? body.provider : 'nvidia';
    const model = typeof body.model === 'string' ? body.model : 'mistralai/mistral-large-4-1t-a52b';
    // Fixed clinical temperature (0.1) — not user-configurable
    const temperature = 0.1;
    const maxTokens = Math.min(4096, Math.max(64, Number(body.maxTokens ?? 1024)));
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 5) : [];
    const attachments = rawAttachments
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        name: typeof item.name === 'string' ? item.name.slice(0, 140) : 'attachment',
        mimeType: typeof item.mimeType === 'string' ? item.mimeType.slice(0, 100) : 'application/octet-stream',
        base64Data:
          typeof item.base64Data === 'string' && item.base64Data.length <= 2_000_000
            ? item.base64Data
            : undefined,
        extractedText:
          typeof item.extractedText === 'string' ? item.extractedText.slice(0, 4000) : undefined,
      }));

    if (!prompt || prompt.length > 16000) {
      return res.status(400).json({ error: 'Invalid prompt payload.' });
    }

    // Resolve server-only API keys from environment variables.
    // NVIDIA NIM hosts both general models and the MedGemma clinical model; a
    // dedicated MedGemma credential can be supplied and is preferred when set.
    const apiKey =
      provider === 'gemini'
        ? process.env.GEMINI_API_KEY
        : provider === 'anthropic'
        ? process.env.ANTHROPIC_API_KEY
        : process.env.NVIDIA_API_KEY_MEDGEMMA ||
          process.env.NVIDIA_API_KEY_MISTRAL ||
          process.env.NVIDIA_API_KEY_AUTOGEN ||
          process.env.OPENAI_API_KEY;

    if (!apiKey) {
      return res.status(503).json({ error: 'AI provider not configured on server.' });
    }

    // Set HttpOnly Secure SameSite session affinity cookie
    res.setHeader(
      'Set-Cookie',
      'olmera_api_session=active; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=900'
    );

    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      for (const att of attachments) {
        if (att.extractedText) {
          parts.push({ text: `[Attachment: ${att.name} (${att.mimeType})]\n${att.extractedText}` });
        }
        if (
          att.base64Data &&
          /^(image\/(jpeg|jpg|png|webp|gif)|application\/pdf|video\/(mp4|webm|quicktime))$/.test(
            att.mimeType.toLowerCase()
          )
        ) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.base64Data,
            },
          });
        }
      }

      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: 'Upstream AI service unavailable.' });
      }
      const data = await upstream.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return res.status(200).json({ text });
    }

    // Default: OpenAI-compatible NVIDIA NIM endpoint
    const attachmentContext = attachments
      .filter((att) => att.extractedText)
      .map((att) => `[Attachment: ${att.name} (${att.mimeType})]\n${att.extractedText}`)
      .join('\n\n');
    const enrichedPrompt = attachmentContext ? `${prompt}\n\n${attachmentContext}` : prompt;

    const messages: Array<{ role: string; content: string }> = [];
    if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });
    messages.push({ role: 'user', content: enrichedPrompt });

    const upstream = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
    });

    if (!upstream.ok) {
      return res.status(502).json({ error: 'Upstream AI service unavailable.' });
    }
    const data = await upstream.json();
    const text = data?.choices?.[0]?.message?.content || '';
    return res.status(200).json({ text });
  } catch {
    return res.status(500).json({ error: 'Internal server error processing AI request.' });
  }
}

/**
 * Olmera Healthcare - Shared Server Auth, CORS, & Validation Helpers for Telecalling APIs
 */

import { getApps, getApp, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { buildAllowedOrigins, isOriginAllowed } from '../../api/llm.js';
import { hashIdentifier, redactPhoneFields } from './cryptoKms.js';

export function hasFirebaseAdminServiceAccount(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
}

export function ensureFirebaseAdmin(): void {
  if (getApps().length > 0) return;

  const projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (serviceAccountJson) {
    initializeApp({
      credential: cert(JSON.parse(serviceAccountJson)),
      projectId,
    });
    return;
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

  if (projectId && clientEmail && privateKey) {
    initializeApp({
      credential: cert({ projectId, clientEmail, privateKey }),
    });
    return;
  }

  if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
    throw new Error(
      'Firebase Admin service account credentials (FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) are required in production.'
    );
  }

  initializeApp({ projectId });
}

export async function verifyBearerUser(req: any): Promise<{ uid: string; email?: string } | null> {
  const authHeader = String(req?.headers?.authorization || '');
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return null;

  try {
    ensureFirebaseAdmin();
    const decoded = await getAuth(getApp()).verifyIdToken(idToken);
    return { uid: decoded.uid, email: decoded.email };
  } catch (err) {
    if (
      process.env.NODE_ENV !== 'production' &&
      process.env.VERCEL !== '1' &&
      !hasFirebaseAdminServiceAccount()
    ) {
      // Local Vite dev fallback when backend service account credentials are not configured in .env
      try {
        const parts = idToken.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          const uid = payload.user_id || payload.sub;
          if (uid) {
            return { uid: String(uid), email: payload.email };
          }
        }
      } catch {
        // Fall through to 401
      }
    }
    console.error('[TelecallingAuth] Firebase ID token verification failed:', err);
    return null;
  }
}

export function applyTelecallingCors(req: any, res: any): boolean {
  const origin = String(req?.headers?.origin || '');
  const allowedOrigins = buildAllowedOrigins();
  if (origin && isOriginAllowed(origin, allowedOrigins)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return true;
  }
  if (origin && !isOriginAllowed(origin, allowedOrigins)) {
    res.status(403).json({ error: 'Origin not permitted.' });
    return true;
  }
  return false;
}

export function sendRedactedJson(res: any, status: number, payload: unknown): void {
  res.status(status).json(redactPhoneFields(payload));
}

export interface MobileValidationResult {
  valid: boolean;
  e164?: string;
  carrierHint?: string;
  error?: string;
}

/**
 * Validates mobile number format and carrier prefix patterns.
 * Supports Indian mobile numbers (+91 / 10-digit starting 6-9) and valid E.164 mobile numbers.
 */
export function validateMobileNumber(rawInput: string): MobileValidationResult {
  const cleaned = String(rawInput || '').replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return { valid: false, error: 'Mobile number is required.' };
  }

  let e164 = cleaned;
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    e164 = `+91${cleaned}`;
  } else if (/^91[6-9]\d{9}$/.test(cleaned)) {
    e164 = `+${cleaned}`;
  }

  if (!/^\+[1-9]\d{9,14}$/.test(e164)) {
    return {
      valid: false,
      error: 'Enter a valid mobile number in E.164 or 10-digit Indian format (e.g. +919876543210).',
    };
  }

  // Reject obvious dummy/repeated digits (e.g. +919999999999 or +910000000000)
  const localDigits = e164.slice(-10);
  if (/^(\d)\1{9}$/.test(localDigits) || localDigits === '1234567890') {
    return {
      valid: false,
      error: 'Repeated or sequential test numbers are not permitted.',
    };
  }

  // Indian carrier prefix check (+91 must start with 6, 7, 8, or 9)
  if (e164.startsWith('+91')) {
    const firstDigit = e164[3];
    if (!['6', '7', '8', '9'].includes(firstDigit)) {
      return {
        valid: false,
        error: 'Indian mobile numbers must begin with 6, 7, 8, or 9 after +91.',
      };
    }
    const carrierHint =
      firstDigit === '9'
        ? 'IN Mobile Carrier (9xxx)'
        : firstDigit === '8'
          ? 'IN Mobile Carrier (8xxx)'
          : firstDigit === '7'
            ? 'IN Mobile Carrier (7xxx)'
            : 'IN Mobile Carrier (6xxx)';
    return { valid: true, e164, carrierHint };
  }

  return { valid: true, e164, carrierHint: 'International GSM/LTE Carrier' };
}

export async function writeTelephonyAuditLog(entry: {
  eventType: string;
  actorUid: string;
  actorRole: 'patient' | 'doctor' | 'admin' | 'system';
  appointmentId?: string;
  callId?: string;
  virtualNumberMasked?: string;
  status?: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    ensureFirebaseAdmin();
    const db = getFirestore();
    const now = new Date();
    const retainUntil = new Date(now.getTime() + 7 * 365 * 24 * 60 * 60 * 1000);
    await db.collection('telephony_audit_logs').add({
      eventType: entry.eventType,
      actorHash: hashIdentifier(entry.actorUid),
      actorRole: entry.actorRole,
      appointmentId: entry.appointmentId || null,
      callId: entry.callId || null,
      virtualNumberMasked: entry.virtualNumberMasked || null,
      status: entry.status || null,
      metadata: redactPhoneFields(entry.metadata || {}),
      createdAt: now.toISOString(),
      retainUntil: retainUntil.toISOString(),
    });
  } catch (err) {
    console.error('[TelephonyAudit] Failed to log event:', err);
  }
}

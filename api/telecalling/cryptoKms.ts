/**
 * Olmera Healthcare - Isolated Telephony KMS & AES-256-GCM Encryption
 *
 * Encrypts verified personal phone numbers at rest using AES-256-GCM with
 * per-record Data Encryption Keys (DEKs) wrapped by a separate master KEK
 * (TELEPHONY_KMS_MASTER_KEY) stored outside the main application database.
 *
 * All key material and encrypted contacts live in backend-only collections
 * (`telephony_kms_keys`, `telephony_private_contacts`) locked in firestore.rules.
 */

import * as crypto from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';

export interface EncryptedPhonePayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyId: string;
  wrappedDek: string;
  dekIv: string;
  dekAuthTag: string;
  algorithm: 'aes-256-gcm';
  version: number;
}

const RAW_PHONE_KEYS = new Set([
  'phone',
  'phonenumber',
  'phone_number',
  'personalphone',
  'personal_phone',
  'rawphone',
  'raw_phone',
  'mobile',
  'mobilenumber',
  'mobile_number',
  'callerphone',
  'calleephone',
]);

/**
 * Resolves the 32-byte Key Encryption Key (KEK) from environment.
 * Falls back to a deterministic process-scoped ephemeral key only in non-production tests.
 */
function getMasterKek(): Buffer {
  const envKey = process.env.TELEPHONY_KMS_MASTER_KEY;
  if (envKey) {
    const trimmed = envKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    const base64Buf = Buffer.from(trimmed, 'base64');
    if (base64Buf.length === 32) {
      return base64Buf;
    }
    throw new Error(
      'Invalid TELEPHONY_KMS_MASTER_KEY format: expected a 64-character hex string or 32-byte base64 key.'
    );
  }

  if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
    throw new Error('TELEPHONY_KMS_MASTER_KEY is required in production.');
  }

  // Non-production dev/test fallback derived outside the database
  const devSeed = process.env.TELEPHONY_DEV_KMS_SEED || 'olmera-dev-telephony-kms-kek-v1';
  return crypto.createHash('sha256').update(devSeed, 'utf8').digest();
}

export function encryptPhoneNumber(
  plainE164: string,
  keyId = `kms-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('base64url')}`
): EncryptedPhonePayload {
  const kek = getMasterKek();
  const dek = crypto.randomBytes(32);

  // Encrypt phone number with DEK
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  const encrypted = Buffer.concat([cipher.update(plainE164, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Wrap DEK with Master KEK
  const dekIv = crypto.randomBytes(12);
  const dekCipher = crypto.createCipheriv('aes-256-gcm', kek, dekIv);
  const wrappedDek = Buffer.concat([dekCipher.update(dek), dekCipher.final()]);
  const dekAuthTag = dekCipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyId,
    wrappedDek: wrappedDek.toString('base64'),
    dekIv: dekIv.toString('base64'),
    dekAuthTag: dekAuthTag.toString('base64'),
    algorithm: 'aes-256-gcm',
    version: 1,
  };
}

export function decryptPhoneNumber(payload: EncryptedPhonePayload): string {
  const kek = getMasterKek();

  const dekDecipher = crypto.createDecipheriv(
    'aes-256-gcm',
    kek,
    Buffer.from(payload.dekIv, 'base64')
  );
  dekDecipher.setAuthTag(Buffer.from(payload.dekAuthTag, 'base64'));
  const dek = Buffer.concat([
    dekDecipher.update(Buffer.from(payload.wrappedDek, 'base64')),
    dekDecipher.final(),
  ]);

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    dek,
    Buffer.from(payload.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

/**
 * Persists wrapped KMS metadata in an isolated collection separate from user/clinical data.
 */
export async function recordKmsKeyMetadata(uid: string, keyId: string): Promise<void> {
  try {
    const db = getFirestore();
    await db.collection('telephony_kms_keys').doc(keyId).set({
      keyId,
      ownerUidHash: hashIdentifier(uid),
      algorithm: 'aes-256-gcm',
      createdAt: new Date().toISOString(),
      status: 'active',
    });
  } catch (err) {
    console.error('[TelephonyKMS] Failed to record KMS key metadata:', err);
    throw err instanceof Error ? err : new Error('Failed to persist KMS key metadata.');
  }
}

export function hashIdentifier(value: string): string {
  const envSalt = process.env.TELEPHONY_AUDIT_SALT?.trim();
  if (!envSalt && (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1')) {
    throw new Error('TELEPHONY_AUDIT_SALT is required in production.');
  }
  const salt = envSalt || 'olmera-telephony-audit-v1';
  return crypto.createHmac('sha256', salt).update(value).digest('hex').slice(0, 24);
}

export function maskPhoneNumber(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  if (digits.length < 4) return '••••••';
  const last4 = digits.slice(-4);
  const prefix = e164.startsWith('+91') ? '+91 ' : '+';
  return `${prefix}••••••${last4}`;
}

/**
 * Gateway-level response sanitizer: strips any raw phone fields recursively
 * so personal phone numbers can never leak in API responses.
 */
export function redactPhoneFields<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map(item => redactPhoneFields(item)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (RAW_PHONE_KEYS.has(k.toLowerCase())) {
        continue;
      }
      out[k] = redactPhoneFields(v);
    }
    return out as T;
  }
  return input;
}

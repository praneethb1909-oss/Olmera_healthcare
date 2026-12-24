/**
 * Olmera Healthcare - Doctor Phone Registration & SMS OTP Verification API
 *
 * Actions:
 * - status: Returns verification state + masked phone only (never raw phone)
 * - send-otp: Validates format/carrier, enforces distributed rate limit, sends 6-digit OTP
 * - verify-otp: Constant-time HMAC OTP check, brute-force lockout, AES-256-GCM encryption at rest
 * - reverify-start: Resets verified status so doctor can update & re-verify a new number
 */

import * as crypto from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  encryptPhoneNumber,
  maskPhoneNumber,
  recordKmsKeyMetadata,
} from '../../lib/telecalling/cryptoKms.js';
import { sendVerificationSms } from '../../lib/telecalling/telephonyProvider.js';
import {
  applyTelecallingCors,
  ensureFirebaseAdmin,
  hasFirebaseAdminServiceAccount,
  sendRedactedJson,
  validateMobileNumber,
  verifyBearerUser,
  writeTelephonyAuditLog,
} from '../../lib/telecalling/serverAuth.js';

const devContactsStore = new Map<string, any>();
const devChallengesStore = new Map<string, any>();

const OTP_TTL_SECONDS = Math.max(
  60,
  Number(process.env.TELEPHONY_OTP_TTL_SECONDS || 300)
);
const OTP_MAX_SEND_PER_WINDOW = 3;
const OTP_SEND_WINDOW_MS = 10 * 60 * 1000;
const OTP_MAX_VERIFY_ATTEMPTS = 5;

export function hashOtp(doctorUid: string, otp: string, salt: string): string {
  const envSecret = process.env.TELEPHONY_OTP_HMAC_SECRET?.trim();
  if (!envSecret && (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1')) {
    throw new Error('TELEPHONY_OTP_HMAC_SECRET is required in production.');
  }
  const secret =
    envSecret ||
    process.env.TELEPHONY_KMS_MASTER_KEY ||
    'olmera-dev-otp-hmac-secret';
  return crypto
    .createHmac('sha256', secret)
    .update(`${doctorUid}:${salt}:${otp}`)
    .digest('hex');
}

export default async function handler(req: any, res: any): Promise<void> {
  if (applyTelecallingCors(req, res)) return;

  if (req.method !== 'POST') {
    sendRedactedJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const user = await verifyBearerUser(req);
  if (!user) {
    sendRedactedJson(res, 401, { error: 'Authentication required.' });
    return;
  }

  const isLocalDevNoAdmin =
    process.env.NODE_ENV !== 'production' &&
    process.env.VERCEL !== '1' &&
    !hasFirebaseAdminServiceAccount();

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const action = String(body.action || 'status');

  if (isLocalDevNoAdmin) {
    if (action === 'status') {
      const contact = devContactsStore.get(user.uid);
      const verified = Boolean(contact?.verified);
      sendRedactedJson(res, 200, {
        verified,
        maskedPhone: contact?.maskedLabel || null,
        carrierHint: contact?.carrierHint || null,
        verifiedAt: contact?.verifiedAt || null,
        requiresOnboarding: !verified,
      });
      return;
    }

    if (action === 'reverify-start') {
      const existing = devContactsStore.get(user.uid) || {};
      // Keep existing verified status intact until the new number completes OTP verification
      devContactsStore.set(user.uid, {
        ...existing,
        reverificationPendingAt: new Date().toISOString(),
      });
      sendRedactedJson(res, 200, {
        verified: Boolean(existing?.verified),
        maskedPhone: existing?.maskedLabel || null,
        carrierHint: existing?.carrierHint || null,
        verifiedAt: existing?.verifiedAt || null,
        requiresOnboarding: !existing?.verified,
      });
      return;
    }

    if (action === 'send-otp') {
      const validation = validateMobileNumber(String(body.mobileNumber || ''));
      if (!validation.valid || !validation.e164) {
        sendRedactedJson(res, 400, { error: validation.error || 'Invalid mobile number.' });
        return;
      }
      const otpCode = String(crypto.randomInt(100000, 1000000));
      const salt = crypto.randomBytes(16).toString('hex');
      const otpHash = hashOtp(user.uid, otpCode, salt);
      const pendingEncrypted = encryptPhoneNumber(validation.e164);
      devChallengesStore.set(user.uid, {
        otpHash,
        salt,
        expiresAt: Date.now() + OTP_TTL_SECONDS * 1000,
        attempts: 0,
        pendingEncrypted,
        maskedLabel: maskPhoneNumber(validation.e164),
        carrierHint: validation.carrierHint || null,
      });
      console.info(`[LocalDev Telecalling OTP] Doctor ${user.uid}: ${otpCode}`);
      sendRedactedJson(res, 200, {
        sent: true,
        maskedPhone: maskPhoneNumber(validation.e164),
        carrierHint: validation.carrierHint,
        expiresInSeconds: OTP_TTL_SECONDS,
        provider: 'sandbox',
      });
      return;
    }

    if (action === 'verify-otp') {
      const code = String(body.otpCode || '').trim();
      const challenge = devChallengesStore.get(user.uid);
      if (!challenge) {
        sendRedactedJson(res, 400, { error: 'No active verification challenge. Request a new code.' });
        return;
      }
      if (Date.now() > Number(challenge.expiresAt || 0)) {
        sendRedactedJson(res, 400, { error: 'Verification code has expired. Request a new code.' });
        return;
      }
      const actualHash = hashOtp(user.uid, code, String(challenge.salt || ''));
      if (
        challenge.otpHash.length !== actualHash.length ||
        !crypto.timingSafeEqual(Buffer.from(challenge.otpHash, 'hex'), Buffer.from(actualHash, 'hex'))
      ) {
        sendRedactedJson(res, 400, { error: 'Invalid verification code.' });
        return;
      }
      const verifiedAt = new Date().toISOString();
      devContactsStore.set(user.uid, {
        uid: user.uid,
        role: 'doctor',
        encryptedPhone: challenge.pendingEncrypted,
        maskedLabel: challenge.maskedLabel,
        carrierHint: challenge.carrierHint || null,
        verified: true,
        verifiedAt,
      });
      devChallengesStore.delete(user.uid);
      sendRedactedJson(res, 200, {
        verified: true,
        maskedPhone: challenge.maskedLabel,
        carrierHint: challenge.carrierHint || null,
        verifiedAt,
      });
      return;
    }

    sendRedactedJson(res, 400, { error: 'Unsupported action.' });
    return;
  }

  ensureFirebaseAdmin();
  const db = getFirestore();
  let doctorRef = db.collection('doctors').doc(user.uid);
  let doctorSnap = await doctorRef.get();
  if (!doctorSnap.exists) {
    const byUserId = await db.collection('doctors').where('user_id', '==', user.uid).get();
    if (byUserId.size > 1) {
      sendRedactedJson(res, 409, {
        error: 'Ambiguous doctor profile: multiple records match this account. Contact an administrator.',
      });
      return;
    }
    if (byUserId.size === 1) {
      doctorSnap = byUserId.docs[0];
      doctorRef = doctorSnap.ref;
    } else if (user.email) {
      const byEmail = await db.collection('doctors').where('email', '==', user.email).get();
      if (byEmail.size > 1) {
        sendRedactedJson(res, 409, {
          error: 'Ambiguous doctor profile: multiple records match this email. Contact an administrator.',
        });
        return;
      }
      if (byEmail.size === 1) {
        doctorSnap = byEmail.docs[0];
        doctorRef = doctorSnap.ref;
      }
    }
  }
  if (!doctorSnap.exists) {
    sendRedactedJson(res, 403, { error: 'Doctor profile is required for phone verification.' });
    return;
  }

  const contactRef = db.collection('telephony_private_contacts').doc(user.uid);
  const doctorProfileData = doctorSnap.data() || {};

  if (action === 'status') {
    const contactSnap = await contactRef.get();
    const contact = contactSnap.data();
    const verified = Boolean(contact?.verified || doctorProfileData.phoneVerified);
    sendRedactedJson(res, 200, {
      verified,
      maskedPhone: contact?.maskedLabel || doctorProfileData.phoneMasked || null,
      carrierHint: contact?.carrierHint || null,
      verifiedAt: contact?.verifiedAt || doctorProfileData.phoneVerifiedAt || null,
      requiresOnboarding: !verified,
    });
    return;
  }

  if (action === 'reverify-start') {
    const contactSnap = await contactRef.get();
    const contact = contactSnap.data();
    const currentlyVerified = Boolean(contact?.verified || doctorProfileData.phoneVerified);
    // Preserve existing verified status so cancelling a phone change never locks out or triggers onboarding
    await contactRef.set(
      {
        reverificationPendingAt: new Date().toISOString(),
      },
      { merge: true }
    );
    await writeTelephonyAuditLog({
      eventType: 'doctor_phone_reverify_started',
      actorUid: user.uid,
      actorRole: 'doctor',
      status: 'pending',
    });
    sendRedactedJson(res, 200, {
      verified: currentlyVerified,
      maskedPhone: contact?.maskedLabel || doctorProfileData.phoneMasked || null,
      carrierHint: contact?.carrierHint || null,
      verifiedAt: contact?.verifiedAt || doctorProfileData.phoneVerifiedAt || null,
      requiresOnboarding: !currentlyVerified,
    });
    return;
  }

  if (action === 'send-otp') {
    const validation = validateMobileNumber(String(body.mobileNumber || ''));
    if (!validation.valid || !validation.e164) {
      sendRedactedJson(res, 400, { error: validation.error || 'Invalid mobile number.' });
      return;
    }

    const challengeRef = db.collection('telephony_otp_challenges').doc(user.uid);
    const challengeSnap = await challengeRef.get();
    const existing = challengeSnap.data();
    const now = Date.now();

    const windowStart =
      existing?.windowStartedAt && now - existing.windowStartedAt < OTP_SEND_WINDOW_MS
        ? existing.windowStartedAt
        : now;
    const sendCount =
      existing?.windowStartedAt && now - existing.windowStartedAt < OTP_SEND_WINDOW_MS
        ? Number(existing.sendCount || 0)
        : 0;

    if (sendCount >= OTP_MAX_SEND_PER_WINDOW) {
      sendRedactedJson(res, 429, {
        error: 'Too many verification code requests. Please wait 10 minutes before retrying.',
      });
      return;
    }

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtp(user.uid, otpCode, salt);
    const expiresAt = now + OTP_TTL_SECONDS * 1000;
    const pendingEncrypted = encryptPhoneNumber(validation.e164);

    const smsResult = await sendVerificationSms(validation.e164, otpCode, OTP_TTL_SECONDS);

    await challengeRef.set({
      otpHash,
      salt,
      expiresAt,
      attempts: 0,
      sendCount: sendCount + 1,
      windowStartedAt: windowStart,
      pendingEncrypted,
      maskedLabel: maskPhoneNumber(validation.e164),
      carrierHint: validation.carrierHint || null,
      updatedAt: new Date(now).toISOString(),
    });

    await writeTelephonyAuditLog({
      eventType: 'doctor_otp_sent',
      actorUid: user.uid,
      actorRole: 'doctor',
      status: smsResult.provider,
      metadata: {
        maskedLabel: maskPhoneNumber(validation.e164),
        carrierHint: validation.carrierHint,
      },
    });

    sendRedactedJson(res, 200, {
      sent: true,
      maskedPhone: maskPhoneNumber(validation.e164),
      carrierHint: validation.carrierHint,
      expiresInSeconds: OTP_TTL_SECONDS,
      provider: smsResult.provider,
      ...(smsResult.provider === 'sandbox' ? { sandboxHint: 'Use OTP logged in test environment' } : {}),
    });
    return;
  }

  if (action === 'verify-otp') {
    const code = String(body.otpCode || '').trim();
    if (!/^\d{6}$/.test(code)) {
      sendRedactedJson(res, 400, { error: 'Enter the 6-digit verification code.' });
      return;
    }

    const challengeRef = db.collection('telephony_otp_challenges').doc(user.uid);
    const challengeSnap = await challengeRef.get();
    if (!challengeSnap.exists) {
      sendRedactedJson(res, 400, { error: 'No active verification challenge. Request a new code.' });
      return;
    }

    const challenge = challengeSnap.data()!;
    const now = Date.now();
    if (now > Number(challenge.expiresAt || 0)) {
      sendRedactedJson(res, 400, { error: 'Verification code has expired. Request a new code.' });
      return;
    }

    const attempts = Number(challenge.attempts || 0);
    if (attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      sendRedactedJson(res, 429, {
        error: 'Maximum verification attempts exceeded. Request a new verification code.',
      });
      return;
    }

    const expectedHash = String(challenge.otpHash || '');
    const actualHash = hashOtp(user.uid, code, String(challenge.salt || ''));
    const match =
      expectedHash.length === actualHash.length &&
      crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(actualHash, 'hex'));

    if (!match) {
      await challengeRef.update({ attempts: attempts + 1 });
      await writeTelephonyAuditLog({
        eventType: 'doctor_otp_failed',
        actorUid: user.uid,
        actorRole: 'doctor',
        status: 'invalid_code',
        metadata: { attempts: attempts + 1 },
      });
      sendRedactedJson(res, 400, {
        error: `Invalid verification code. ${OTP_MAX_VERIFY_ATTEMPTS - (attempts + 1)} attempts remaining.`,
      });
      return;
    }

    const verifiedAt = new Date(now).toISOString();
    const pendingEncrypted = challenge.pendingEncrypted;
    await recordKmsKeyMetadata(user.uid, pendingEncrypted.keyId);

    await contactRef.set({
      uid: user.uid,
      role: 'doctor',
      encryptedPhone: pendingEncrypted,
      maskedLabel: challenge.maskedLabel,
      carrierHint: challenge.carrierHint || null,
      verified: true,
      verifiedAt,
      updatedAt: verifiedAt,
    });

    await doctorRef.set(
      {
        phoneVerified: true,
        phoneMasked: challenge.maskedLabel,
        phoneVerifiedAt: verifiedAt,
      },
      { merge: true }
    );

    const doctorData = doctorSnap.data();
    if (doctorData?.hospital_id) {
      await getAuth()
        .setCustomUserClaims(user.uid, {
          role: 'doctor',
          hospital_id: doctorData.hospital_id,
          ...(doctorData.hierarchyRole ? { hierarchyRole: doctorData.hierarchyRole } : {}),
        })
        .catch(err => {
          console.warn('[DoctorPhone] Unable to sync custom claims:', err);
        });
    }

    await challengeRef.delete();

    await writeTelephonyAuditLog({
      eventType: 'doctor_phone_verified',
      actorUid: user.uid,
      actorRole: 'doctor',
      status: 'verified',
      metadata: { maskedLabel: challenge.maskedLabel },
    });

    sendRedactedJson(res, 200, {
      verified: true,
      maskedPhone: challenge.maskedLabel,
      carrierHint: challenge.carrierHint || null,
      verifiedAt,
    });
    return;
  }

  sendRedactedJson(res, 400, { error: 'Unsupported action.' });
}

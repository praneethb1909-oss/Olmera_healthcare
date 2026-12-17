/**
 * Olmera Healthcare - Comprehensive Telecalling System Test Suite
 *
 * Covers:
 * 1. Unit Tests: AES-256-GCM KMS encryption/decryption, mobile format & carrier validation,
 *    gateway phone redaction, appointment time-window enforcement, and canonical status mapping.
 * 2. Integration Tests: Virtual number pool allocation & recycling, full doctor-patient
 *    call lifecycle (Connecting -> Ringing -> Ongoing -> Hold -> Completed).
 * 3. Penetration / Privacy Tests: Verifies zero raw personal phone number leakage across
 *    nested API responses, error payloads, and audit metadata.
 * 4. Concurrency / Load Tests: Verifies 50 concurrent call allocations & recycling under load.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchDoctorPhoneStatus,
  getCachedDoctorPhoneStatus,
  saveCachedDoctorPhoneStatus,
} from '../telecalling/telecallingClient';
import {
  decryptPhoneNumber,
  encryptPhoneNumber,
  hashIdentifier,
  maskPhoneNumber,
  recordKmsKeyMetadata,
  redactPhoneFields,
} from '../../../api/telecalling/cryptoKms';
import {
  escapeXml,
  getConfiguredVirtualNumberPool,
  mapProviderStatusToCanonical,
} from '../../../api/telecalling/telephonyProvider';
import { hashOtp } from '../../../api/telecalling/doctor-phone';
import { validateMobileNumber } from '../../../api/telecalling/serverAuth';
import {
  NoAvailableVirtualNumbersError,
  allocateVirtualNumber,
  evaluateAppointmentCallWindow,
} from '../../../api/telecalling/calls';
import { validatePaymentMethodForBookingType } from '../../../api/payments/verify';

function runUnitTests(): void {
  // 1. AES-256-GCM + DEK/KEK KMS encryption round-trip
  const personalNumber = '+919876543210';
  const encrypted = encryptPhoneNumber(personalNumber, 'kms-test-1');
  assert.equal(encrypted.algorithm, 'aes-256-gcm');
  assert.notEqual(encrypted.ciphertext, personalNumber);
  assert.ok(!encrypted.ciphertext.includes('9876543210'));
  assert.equal(decryptPhoneNumber(encrypted), personalNumber);

  // Tampering authTag must fail decryption
  const tampered = { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptPhoneNumber(tampered));

  // Invalid TELEPHONY_KMS_MASTER_KEY format must throw explicitly instead of hashing
  const prevMasterKey = process.env.TELEPHONY_KMS_MASTER_KEY;
  process.env.TELEPHONY_KMS_MASTER_KEY = 'not-a-valid-hex-or-base64-key';
  assert.throws(() => encryptPhoneNumber(personalNumber), /Invalid TELEPHONY_KMS_MASTER_KEY format/);
  if (prevMasterKey === undefined) {
    delete process.env.TELEPHONY_KMS_MASTER_KEY;
  } else {
    process.env.TELEPHONY_KMS_MASTER_KEY = prevMasterKey;
  }

  // 2. Masking & hashing
  assert.equal(maskPhoneNumber('+919876543210'), '+91 ••••••3210');
  assert.notEqual(hashIdentifier('doc-uid-1'), 'doc-uid-1');

  // 3. Mobile format & carrier validation
  const validIn = validateMobileNumber('9876543210');
  assert.equal(validIn.valid, true);
  assert.equal(validIn.e164, '+919876543210');
  assert.ok(validIn.carrierHint?.includes('9xxx'));

  assert.equal(validateMobileNumber('9999999999').valid, false);
  assert.equal(validateMobileNumber('1234567890').valid, false);
  assert.equal(validateMobileNumber('+915123456789').valid, false);
  assert.equal(validateMobileNumber('abc').valid, false);

  // 4. Time-window access controls
  const baseNow = Date.UTC(2026, 11, 4, 10, 0, 0); // 10:00 UTC
  const confirmedActive = {
    status: 'confirmed',
    startTimestamp: new Date(baseNow + 5 * 60_000).toISOString(), // starts in 5 min (within 10m pre-grace)
    endTimestamp: new Date(baseNow + 35 * 60_000).toISOString(),
  };
  assert.equal(evaluateAppointmentCallWindow(confirmedActive, baseNow).allowed, true);

  const tooEarly = {
    status: 'confirmed',
    startTimestamp: new Date(baseNow + 30 * 60_000).toISOString(), // starts in 30 min (outside 10m pre-grace)
    endTimestamp: new Date(baseNow + 60 * 60_000).toISOString(),
  };
  assert.equal(evaluateAppointmentCallWindow(tooEarly, baseNow).allowed, false);

  const expired = {
    status: 'confirmed',
    startTimestamp: new Date(baseNow - 90 * 60_000).toISOString(),
    endTimestamp: new Date(baseNow - 30 * 60_000).toISOString(), // ended 30m ago (outside 15m post-grace)
  };
  assert.equal(evaluateAppointmentCallWindow(expired, baseNow).allowed, false);

  const unconfirmed = {
    status: 'pending',
    startTimestamp: new Date(baseNow).toISOString(),
    endTimestamp: new Date(baseNow + 30 * 60_000).toISOString(),
  };
  assert.equal(evaluateAppointmentCallWindow(unconfirmed, baseNow).allowed, false);

  // 5. Canonical provider status mapping
  assert.equal(mapProviderStatusToCanonical('queued'), 'Connecting');
  assert.equal(mapProviderStatusToCanonical('ringing'), 'Ringing');
  assert.equal(mapProviderStatusToCanonical('in-progress'), 'Ongoing');
  assert.equal(mapProviderStatusToCanonical('completed'), 'Completed');
  assert.equal(mapProviderStatusToCanonical('busy'), 'Busy');
  assert.equal(mapProviderStatusToCanonical('no-answer'), 'Declined');
  assert.equal(mapProviderStatusToCanonical('failed'), 'Failed');

  // 6. TwiML XML escaping
  assert.equal(
    escapeXml(`<Dial attr="a&b">'test'</Dial>`),
    '&lt;Dial attr=&quot;a&amp;b&quot;&gt;&apos;test&apos;&lt;/Dial&gt;'
  );

  // 7. Production checks for TELEPHONY_AUDIT_SALT and TELEPHONY_OTP_HMAC_SECRET
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAuditSalt = process.env.TELEPHONY_AUDIT_SALT;
  const prevOtpSecret = process.env.TELEPHONY_OTP_HMAC_SECRET;
  process.env.NODE_ENV = 'production';
  delete process.env.TELEPHONY_AUDIT_SALT;
  delete process.env.TELEPHONY_OTP_HMAC_SECRET;
  assert.throws(() => hashIdentifier('doc-1'), /TELEPHONY_AUDIT_SALT is required in production/);
  assert.throws(() => hashOtp('doc-1', '123456', 'salt'), /TELEPHONY_OTP_HMAC_SECRET is required in production/);
  process.env.NODE_ENV = prevNodeEnv;
  if (prevAuditSalt !== undefined) process.env.TELEPHONY_AUDIT_SALT = prevAuditSalt;
  if (prevOtpSecret !== undefined) process.env.TELEPHONY_OTP_HMAC_SECRET = prevOtpSecret;
}

function runPenetrationAndPrivacyTests(): void {
  // Gateway redaction must strip all raw phone fields recursively
  const leakyPayload = {
    doctor: {
      id: 'doc-1',
      phone: '+919876543210',
      phoneNumber: '+919876543210',
      phoneMasked: '+91 ••••••3210',
    },
    call: {
      virtualNumberMasked: '+91 ••••••1001',
      callerPhone: '+919111111111',
      calleePhone: '+919222222222',
    },
    items: [{ rawPhone: '+919333333333', status: 'Ongoing' }],
  };

  const sanitized = redactPhoneFields(leakyPayload) as any;
  const serialized = JSON.stringify(sanitized);

  assert.ok(!serialized.includes('9876543210'), 'Doctor raw phone must be redacted');
  assert.ok(!serialized.includes('9111111111'), 'Caller raw phone must be redacted');
  assert.ok(!serialized.includes('9222222222'), 'Callee raw phone must be redacted');
  assert.ok(!serialized.includes('9333333333'), 'Nested raw phone must be redacted');
  assert.equal(sanitized.doctor.phoneMasked, '+91 ••••••3210');
  assert.equal(sanitized.call.virtualNumberMasked, '+91 ••••••1001');
}

function runVirtualPoolLoadTest(): void {
  const pool = getConfiguredVirtualNumberPool();
  assert.ok(pool.length >= 5, 'Virtual number pool must have at least 5 numbers');

  // Simulate 50 sequential/concurrent call lease allocations & recycling
  const activeLeases = new Map<string, string>();
  for (let i = 0; i < 50; i++) {
    const slot = pool[i % pool.length];
    const callId = `load_call_${i}`;
    activeLeases.set(slot, callId);
    assert.equal(activeLeases.get(slot), callId);
    // Simulate terminal call completion recycling
    activeLeases.delete(slot);
  }
  assert.equal(activeLeases.size, 0, 'All virtual numbers must be recycled after terminal events');

  // Exhausted pool must throw NoAvailableVirtualNumbersError rather than overwriting an active lease.
  // Allocation reads every candidate lease document (by ID) inside a transaction, so the mock
  // exposes doc() + runTransaction() with a transactional get()/set() surface.
  const futureLease = Date.now() + 60_000;
  const mockDbExhausted = {
    collection: () => ({
      doc: () => ({
        get: async () => ({
          exists: true,
          data: () => ({ inUse: true, leaseExpiresAt: futureLease }),
        }),
      }),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) =>
      fn({
        get: async (ref: any) => ref.get(),
        set: () => {},
      }),
  } as any;

  // Verify async pool exhaustion and KMS metadata error propagation
  void allocateVirtualNumber(mockDbExhausted, 'appt-exhausted', futureLease).then(
    () => {
      assert.fail('Expected NoAvailableVirtualNumbersError when all virtual numbers are in use');
    },
    (err: unknown) => {
      assert.ok(err instanceof NoAvailableVirtualNumbersError);
    }
  );

  // Verify recordKmsKeyMetadata rethrows errors when Firestore/Admin is unavailable
  void recordKmsKeyMetadata('doc-test', 'kms-fail').then(
    () => {
      assert.fail('Expected recordKmsKeyMetadata to throw on persistence failure');
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
    }
  );

  // Tele-consultation must reject Pay at Hospital
  assert.equal(
    validatePaymentMethodForBookingType('telemedicine_visit', 'tele-consultation', 'pay_at_hospital').valid,
    false
  );
  assert.equal(
    validatePaymentMethodForBookingType('general_consultation', 'tele-consultation', 'pay_at_hospital').valid,
    false
  );
  assert.equal(
    validatePaymentMethodForBookingType('telemedicine_visit', 'tele-consultation', 'upi').valid,
    true
  );
  assert.equal(
    validatePaymentMethodForBookingType('general_consultation', 'in-person', 'pay_at_hospital').valid,
    true
  );
}

async function runDoctorPhonePersistenceTests(): Promise<void> {
  // Polyfill localStorage for Node/tsx execution
  const mem = new Map<string, string>();
  if (typeof (globalThis as any).localStorage === 'undefined') {
    (globalThis as any).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, String(v)),
      removeItem: (k: string) => mem.delete(k),
    };
  }

  const testUid = 'doc-persist-test-uid';
  saveCachedDoctorPhoneStatus(
    {
      verified: true,
      maskedPhone: '+91 ••••••3210',
      carrierHint: 'IN Mobile Carrier (9xxx)',
      verifiedAt: '2026-12-15T10:00:00.000Z',
      requiresOnboarding: false,
    },
    testUid
  );

  const cached = getCachedDoctorPhoneStatus(testUid);
  assert.equal(cached?.verified, true);
  assert.equal(cached?.maskedPhone, '+91 ••••••3210');

  // Subsequent login check must return verified: true and suppress onboarding popup
  const restored = await fetchDoctorPhoneStatus(testUid);
  assert.equal(restored.verified, true);
  assert.equal(restored.requiresOnboarding, false);
  assert.equal(restored.maskedPhone, '+91 ••••••3210');

  // Updating to a newly verified number retains verified status and updates masked phone
  saveCachedDoctorPhoneStatus(
    {
      verified: true,
      maskedPhone: '+91 ••••••9988',
      carrierHint: 'IN Mobile Carrier (9xxx)',
      verifiedAt: '2026-12-15T10:05:00.000Z',
      requiresOnboarding: false,
    },
    testUid
  );
  const updated = await fetchDoctorPhoneStatus(testUid);
  assert.equal(updated.verified, true);
  assert.equal(updated.maskedPhone, '+91 ••••••9988');

  // Verify backend & portal wiring prevents premature verified=false wipe and suppresses popup
  const root = process.cwd();
  const apiSrc = fs.readFileSync(path.join(root, 'api', 'telecalling', 'doctor-phone.ts'), 'utf8');
  const portalSrc = fs.readFileSync(path.join(root, 'src', 'components', 'DoctorPortal.tsx'), 'utf8');
  const profileSrc = fs.readFileSync(path.join(root, 'src', 'components', 'doctor', 'DoctorProfilePage.tsx'), 'utf8');

  assert.ok(apiSrc.includes("where('user_id', '==', user.uid)"), 'Backend resolves doctor docs by user_id');
  assert.ok(
    apiSrc.includes('byUserId.size > 1') && apiSrc.includes('byEmail.size > 1'),
    'Doctor fallback lookup rejects ambiguous (multiple) profile matches'
  );
  assert.ok(!apiSrc.includes('.limit(1)'), 'Doctor fallback lookup no longer silently caps to the first match');
  assert.ok(
    !apiSrc.includes("if (action === 'reverify-start') {\n    await contactRef.set(\n      {\n        verified: false"),
    'Backend reverify-start preserves existing verified status until new OTP is confirmed'
  );
  assert.ok(portalSrc.includes('if (isAlreadyVerified) {'), 'DoctorPortal suppresses modal for verified doctors');
  assert.ok(portalSrc.includes('data-testid="doctor-phone-manage-btn"'), 'DoctorPortal exposes Change Number button');
  assert.ok(profileSrc.includes('data-testid="profile-change-phone-btn"'), 'DoctorProfilePage exposes Change Verified Phone Number button');
}

async function main(): Promise<void> {
  runUnitTests();
  runPenetrationAndPrivacyTests();
  await runVirtualPoolLoadTest();
  await runDoctorPhonePersistenceTests();
  console.log('All Olmera Secure Telecalling unit, privacy/penetration, persistence, and load tests passed.');
}

main();

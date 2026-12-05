# Olmera Secure Doctor–Patient Telecalling Deployment Guide

## 1. Architecture Overview
- **Phone Vault & Isolated KMS (`api/telecalling/cryptoKms.ts`):**
  - Personal mobile numbers are encrypted with **AES-256-GCM** using per-record Data Encryption Keys (DEKs) wrapped by `TELEPHONY_KMS_MASTER_KEY`.
  - Encrypted contacts (`telephony_private_contacts`), OTP challenges (`telephony_otp_challenges`), KMS metadata (`telephony_kms_keys`), and virtual number leases (`telephony_virtual_numbers`) are locked down in `firestore.rules` (`allow read, write: if false;`) so only backend Firebase Admin SDK workflows can access them.
- **Doctor Verification (`api/telecalling/doctor-phone.ts`):**
  - Mandatory on first Doctor Portal login (`DoctorPhoneVerificationModal.tsx`) with E.164 / Indian carrier validation, 6-digit HMAC-hashed SMS OTP, rate limiting (3 sends / 10 min), brute-force lockout (5 attempts), and self-service re-verification.
- **Number-Masked Calling (`api/telecalling/calls.ts` & `api/telecalling/webhook.ts`):**
  - Enforces confirmed appointment status and `[start - 10 min, end + 15 min]` call window.
  - Bridges real PSTN calls via Twilio Voice `<Dial callerId="virtualNumber">` so neither device ever sees the other party's personal number.
  - Syncs live states (`Connecting`, `Ringing`, `Ongoing`, `Hold`, `Completed`, `Busy`, `Declined`, `Failed`) to `telephony_calls` and `appointments` for real-time Patient & Doctor portal updates.

## 2. Required Environment Variables (Vercel / Backend)
```env
# Isolated KMS Master Key (32-byte hex or base64, stored outside Firestore)
TELEPHONY_KMS_MASTER_KEY=<64-hex-char-or-32-byte-base64-key>
TELEPHONY_OTP_HMAC_SECRET=<random-secret>
TELEPHONY_AUDIT_SALT=<random-salt>

# Twilio Production PSTN & SMS Credentials
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_SMS_FROM=+918045681001
TELEPHONY_VIRTUAL_NUMBER_POOL=+918045681001,+918045681002,+918045681003,+918045681004,+918045681005

# Configurable Windows & Limits
TELEPHONY_OTP_TTL_SECONDS=300
TELEPHONY_PRE_GRACE_MINUTES=10
TELEPHONY_POST_GRACE_MINUTES=15
TELEPHONY_MAX_CALL_SECONDS=1800
PUBLIC_APP_URL=https://olmera-healthcare.vercel.app
```

## 3. Rollout Checklist
1. Deploy updated `firestore.rules`: `firebase deploy --only firestore:rules`
2. Set all `TELEPHONY_*` and `TWILIO_*` environment variables in Vercel Project Settings.
3. Run verification suite:
   ```bash
   npm run test:telecalling
   npm run typecheck
   npm run build
   ```
4. Verify Twilio Voice webhook reaches `https://<your-domain>/api/telecalling/webhook` with valid `X-Twilio-Signature`.

# Security Policy

> **Olmera Healthcare — Security Policy, Architecture & Controls**
> **Status:** Active engineering specification & audited baseline (Last audited: `2026-12-24`).
> **Important honesty notice:** No software system can truthfully guarantee a "100% unhackable" state. This document defines Olmera's formal security policies, maps **verified implemented controls** to exact source files, records the **targeted hardening fixes** applied during our audit, and transparently lists **known residual gaps** that require follow-up engineering or external operational setup before handling regulated production Protected Health Information (PHI).

---

## Supported Versions

Security updates and patches are provided only for the actively maintained versions below:

| Component / Version | Supported | Security Patch Policy |
| --- | --- | --- |
| **Web App & Serverless APIs** (`main` / latest production deployment; rolling `0.0.x` in `package.json`) | :white_check_mark: | Continuously patched on latest production deployment |
| **Mobile App — Flutter** (`mobile_flutter` `1.0.x`, current `1.0.0+3`) | :white_check_mark: | Patched via latest `1.0.x` release |
| **Mobile App — Flutter** (`< 1.0.0`) | :x: | Upgrade to latest `1.0.x` release |
| **Superseded branches, preview builds & unmerged forks** | :x: | Not covered by security updates |

> Always run the latest deployed commit/release. Security fixes are not backported to deprecated branches or older mobile builds.

---

## Reporting a Vulnerability

If you discover a security vulnerability affecting Olmera Healthcare (web portal, serverless APIs, Firestore/Storage rules, mobile app, AI/RAG pipelines, or third-party integrations), **please disclose it privately — never open a public issue, pull request, or social post containing exploit details, credentials, or patient data.**

### Where to Report
- **Private email:** `security@olmera.health` *(replace with your monitored mailbox or GitHub Private Vulnerability Reporting URL before public launch)*
- **GitHub Security Advisories:** Use the repository's **Security → Report a vulnerability** form when enabled.

### What to Include
1. Affected component, URL, endpoint, file path, or version/commit SHA.
2. Clear reproduction steps or a minimal proof-of-concept using **synthetic test data only** (never access, download, or modify real patient records).
3. Potential security/clinical impact and any suggested remediation.
4. Your preferred contact method and whether you would like credit if the report is resolved.

### Response Timeline & Status Updates
| Milestone | P0 Critical (CVSS 9.0–10.0) | P1 High (CVSS 7.0–8.9) | P2 Medium (CVSS 4.0–6.9) | P3 Low (CVSS 0.1–3.9) |
| --- | --- | --- | --- | --- |
| **Initial acknowledgement** | Within **24 hours** | Within **2 business days** | Within **3 business days** | Within **5 business days** |
| **Triage & severity confirmation** | Within **48 hours** | Within **4 business days** | Within **5 business days** | Within **10 business days** |
| **Ongoing progress updates** | Every **24–48 hours** | Every **3–5 days** | Weekly | Bi-weekly or on milestone |
| **Target remediation** | **24–48 hours** | **7 days** | **30 days** | **90 days** |

### What to Expect If Your Report Is Accepted
1. We confirm severity, reproduce the issue in an isolated environment, and open an internal remediation ticket.
2. We develop, test, and deploy a fix (or compensating control) without exposing unpatched details publicly.
3. We coordinate disclosure with you after the fix is deployed (default embargo: **90 days** from receipt, or earlier once users have updated).
4. With your permission, we publish a security advisory acknowledging your contribution.

### What to Expect If Your Report Is Declined
1. You will receive a written explanation detailing why the report was closed (for example: duplicate of a known item, out of scope, not reproducible, theoretical without exploit path, or already documented in Section 10).
2. You may reply with additional technical evidence or exploit impact details to request re-evaluation.

### Safe Harbor & Out-of-Scope Testing
- **Authorized (Safe Harbor):** Good-faith research strictly limited to your own test accounts and synthetic data, following this disclosure policy, will not trigger legal action.
- **Out of Scope / Prohibited:**
  - Accessing, exfiltrating, altering, or deleting real patient/doctor PHI or production accounts.
  - Denial-of-service (DoS/DDoS), stress testing, or automated volumetric fuzzing against production endpoints.
  - Phishing, social engineering, or physical intrusion targeting staff, hospitals, or patients.
  - Spam, clickjacking on static non-sensitive pages, missing best-practice headers without demonstrable exploit, or findings already listed in **Known Residual Gaps** (Section 10).

---

## Security Governance Policies

### Data Classification & Handling Policy
| Tier | Examples | Required Controls |
| --- | --- | --- |
| **Public** | Marketing pages, hospital catalog metadata (`hospitals`, `departments`, `medical_types`), `robots.txt` | Integrity protection (admin-only writes) |
| **Internal** | Non-sensitive app config, anonymized aggregate metrics, build artifacts | Authenticated/org access only |
| **Confidential** | Staff emails, operational logs, API schemas, hospital AI configuration metadata | RBAC + TLS + `Cache-Control: no-store` |
| **Restricted (PHI / PII / Secrets)** | Patient records, reports, prescriptions, lab biomarkers, phone numbers, chat envelopes, API keys, service accounts, KMS keys | E2EE/AES-256-GCM encryption at rest, TLS/HSTS in transit, strict RBAC + `hospital_id` isolation, PHI redaction prior to AI/RAG/telemetry, audit logging, GDPR/DPDP erasure support |

- **Data retention & erasure:** Telephony audit logs carry a 7-year `retainUntil` window; patient RAG vectors support targeted erasure via `POST /api/rag` (`action: 'delete_patient'`); cached local session/location data is purged on logoff/reset.

### Access Lifecycle & Acceptable Use Policy
- **Least privilege:** Every user and staff role receives only the minimum permissions defined in `src/services/auth/rbac.ts`. Laboratory and pharmacy staff require explicit Master Admin approval before login.
- **Onboarding & offboarding:** Deactivating or suspending an account (`admins/{uid}.status != 'active'` or `user_roles/{uid}.status in ['revoked', 'suspended']`) must immediately revoke Firestore, Storage, and session access; revoke Firebase refresh tokens on compromise or termination.
- **Device & credential hygiene:** Shared clinical workstations must rely on the 15-minute HIPAA automatic logoff timeout (`src/services/auth/sessionManager.ts`), lock screens when unattended, and never cache credentials in plain text or browser bookmarks.

### Third-Party Vendor & AI Model Governance Policy
- **Vendor compliance:** Before processing real PHI in production, execute signed Business Associate Agreements (BAAs) / Data Processing Agreements (DPAs) with all subprocessors (Firebase/GCP, Vercel, Upstash, Qdrant Cloud, Twilio, Sentry, Razorpay, and any LLM/OCR provider).
- **Zero-training & data minimization:** External LLM/OCR providers must be configured with zero-data-retention / no-model-training enterprise terms; apply `redactPhiForRag()` prior to RAG embedding, vector indexing, or prompt dispatch.
- **Human-in-the-loop clinical safety:** AI-generated clinical summaries, OCR extractions (`requiresClinicianReview: true`), biomarker analyses, and A2A medication-safety recommendations must never auto-execute clinical orders without licensed clinician review and approval. Clinical LLM temperature is locked to `0.1`.

### Cryptographic Key Management & Rotation Policy
- **Key separation:** Data Encryption Keys (DEKs) are generated per record (`lib/telecalling/cryptoKms.ts`) and wrapped by an environment-managed master KEK (`TELEPHONY_KMS_MASTER_KEY`). Never store KEKs in Firestore, Qdrant, Redis, or source control.
- **Entropy requirements:** Cryptographic keys, salts, IVs, CSRF tokens, and secrets must originate from a CSPRNG (`crypto.randomBytes` / `globalThis.crypto.getRandomValues`).
- **Rotation schedule:** Rotate API keys, webhook secrets, and salts every **90 days** (immediately upon suspicion of exposure or personnel departure). Re-wrap DEKs on master KEK rotation.

### Secure SDLC & Supply-Chain Policy
- **Protected main branch:** Require peer review, passing `npm run typecheck`, `npm run build`, and `npm run lint`, and secret scanning before merging to `main`.
- **Dependency integrity:** Commit `package-lock.json` and `mobile_flutter/pubspec.lock`; remove unused packages promptly; triage `npm audit` and Dependabot/GitHub security alerts per the remediation SLAs above.
- **Source maps & artifacts:** Upload production source maps to Sentry only via build-time `SENTRY_AUTH_TOKEN` (never committed, never prefixed with `VITE_`), ensuring hidden maps are deleted from public `dist/` assets after upload.

---

## 1. Security Objectives & Threat Model

Olmera Healthcare processes sensitive clinical data (patient demographics, medical reports, lab biomarkers, prescriptions, diagnostic documents, telephony metadata, and AI-assisted clinical summaries). Our security architecture defends against:

| Threat Vector | Primary Defenses | Source of Truth |
| --- | --- | --- |
| **Unauthorized access / IDOR** | Firebase Auth + Admin SDK `verifyIdToken()`, Firestore & Storage default-deny rules, RBAC matrix, `hospital_id` isolation | `firestore.rules`, `storage.rules`, `src/services/auth/rbac.ts`, `api/llm.ts` |
| **Feature hijacking / privilege escalation** | Protected role/hierarchy/status/hospital fields on `users` & `doctors`, senior-doctor approval gate, strict `admin` active-status check in both Firestore and Storage | `firestore.rules`, `storage.rules`, `src/services/clinical/doctorManagementService.ts` |
| **Tampering & integrity attacks** | AES-256-GCM authentication tags, SHA-256 MCP context checksums, hash-chained A2A audit ledger, server-side authoritative pricing/coupon checks, Firestore `transactions` arithmetic validation | `src/services/security/e2eeService.ts`, `src/services/ai/mcp/mcpIntegration.ts`, `src/services/ai/a2a/a2aFramework.ts`, `api/payments/verify.ts` |
| **Credential brute-force & CSRF** | Persistent distributed rate limiting (Upstash Redis REST / Firestore Admin SDK, fail-closed in production), double-submit `olmera_csrf` cookie + `X-CSRF-Token` header with constant-time comparison | `api/auth/rate-limit.ts`, `api/llm.ts`, `src/services/security/securityControls.ts` |
| **Injection, XSS & malicious uploads** | Output escaping, tag/handler stripping, SQL/NoSQL pattern detection, file magic-byte signature + extension + MIME + size validation, XML escaping in TwiML | `src/services/security/securityControls.ts`, `lib/telecalling/telephonyProvider.ts` |
| **Secret & PHI exfiltration** | Server-only API keys (never `VITE_`), PHI Safe Harbor redaction before RAG/AI/telemetry, HIPAA-safe Sentry `dataCollection` + masked Session Replay, `Cache-Control: no-store` on clinical APIs | `api/`, `lib/qdrant.ts`, `src/services/ai/rag/medicalRagService.ts`, `src/instrument.ts`, `vercel.json` |
| **Webhook spoofing & replay** | Twilio HMAC-SHA1 signature verification with `crypto.timingSafeEqual` (fail-closed in production/Vercel), single-use expiring OTPs and password reset tokens | `lib/telecalling/telephonyProvider.ts`, `api/telecalling/webhook.ts`, `src/services/security/securityControls.ts` |

---

## 2. Encryption & Cryptographic Specifications

### 2.1 Data in Transit
- **HSTS:** `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` (`vercel.json`).
- **HTTPS enforcement:** CSP `upgrade-insecure-requests` (`vercel.json`).
- **Third-party transport:** All server-to-service traffic (Firebase Admin, Upstash Redis REST, Qdrant Cloud `:6333` HTTPS, NVIDIA/Gemini/OCR/FHIR/Twilio) runs over TLS.
- **CSRF cookie transport:** `olmera_csrf` sets `SameSite=Strict` and appends `; Secure` on all `https:` origins (`src/services/security/securityControls.ts`).

### 2.2 End-to-End Encryption (E2EE) & Vault Encryption
- **Clinical messaging & EHR vault service** (`src/services/security/e2eeService.ts`):
  - Asymmetric key agreement: **ECDH P-256** (`generateIdentityKeyPair`, `deriveSharedSecretKey`, non-extractable `CryptoKey`s).
  - Symmetric authenticated encryption: **AES-256-GCM** with fresh random 12-byte IV per message.
  - Passphrase-derived vault keys: **PBKDF2-SHA256** (100,000 iterations, unique random 16-byte salt per encryption).
- **Client-side clinical file vault** (`src/services/security/securityControls.ts`):
  - `encryptSensitivePayload()` uses **AES-256-GCM** with a unique 16-byte random PBKDF2 salt and 12-byte random IV per write (`aes256gcm:<saltHex>:<ivHex>:<ciphertextB64>`).
  - **Fail-closed guarantee (hardened in this audit):** Silently falling back to unencrypted `plain_b64:` storage has been removed; both `encryptSensitivePayload()` and `decryptSensitivePayload()` now throw `WebCryptoUnavailableError` / format errors instead of handling plaintext or unencrypted Base64 payloads.
- **Telephony PII Vault (Envelope KMS)** (`lib/telecalling/cryptoKms.ts`):
  - Personal phone numbers are encrypted at rest with per-record **32-byte AES-256-GCM Data Encryption Keys (DEKs)**, wrapped by a separate master **Key Encryption Key (KEK)** supplied via `TELEPHONY_KMS_MASTER_KEY` (64-hex or 32-byte base64, required in production/Vercel).
  - Raw phone fields are recursively stripped from API responses via `redactPhoneFields()`.
  - Telephony KMS collections (`telephony_kms_keys`, `telephony_private_contacts`, `telephony_otp_challenges`, `telephony_virtual_numbers`) are locked `allow read, write: if false;` in `firestore.rules` (Admin SDK only).

### 2.3 Password Hashing & Integrity Verification
- **Password hashing** (`src/services/security/securityControls.ts`): Salted **PBKDF2-SHA256** (`100,000` iterations, unique 16-byte salt, constant-time equality check via `constantTimeEqual`). Iteration count is parsed from the stored hash (`pbkdf2_sha256$<iterations>$<hex>`) to support future upgrades. Throws `WebCryptoUnavailableError` if SubtleCrypto is missing.
- **MCP context integrity** (`src/services/ai/mcp/mcpIntegration.ts`): Serialized contexts carry a SHA-256 digest (`computeSha256Hex`) verified on deserialization; tampered payloads are rejected.
- **A2A tamper-evident audit chain** (`src/services/ai/a2a/a2aFramework.ts`): Each audit entry hashes its canonical JSON together with `previousChecksum` using SHA-256 (WebCrypto or Node `crypto.createHash`); `verifyAuditIntegrity()` detects modification or reordering.
- **Hospital identifier hashing** (`lib/telecalling/cryptoKms.ts`): HMAC-SHA256 with `TELEPHONY_AUDIT_SALT` (required in production/Vercel).

### 2.4 PHI Redaction & Telemetry Privacy
- **Medical RAG redaction** (`src/services/ai/rag/medicalRagService.ts`): `redactPhiForRag()` masks emails, phone numbers, SSN/Aadhaar/MRN patterns, and explicit `Patient Name:` labels before embedding, Qdrant upsert, or LLM synthesis.
- **Qdrant vector isolation** (`lib/qdrant.ts`, `api/rag.ts`): Separate collections for curated guidelines (`olmera_medical_kb`) and patient records (`olmera_patient_records`), filtered by indexed `patient_id` keyword payloads; supports GDPR Right to Erasure (`delete_patient`).
- **Sentry privacy defaults** (`src/instrument.ts`):
  - `dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false }`.
  - Session Replay runs with `maskAllText: true`, `blockAllMedia: true`, `maskAllInputs: true`, and **no** `networkDetailAllowUrls` so HTTP request/response bodies containing PHI are never recorded.
- **Server-side AI summary logging** (`api/ai/summarize.ts`): Logs metadata only — never prompts, patient records, model outputs, or API keys.

---

## 3. Authentication, Authorization & Access Control

### 3.1 Authentication Mechanisms
- **Identity provider:** Firebase Authentication with cryptographic server-side JWT verification via Firebase Admin SDK (`verifyIdToken()` in `api/llm.ts` and `lib/telecalling/serverAuth.ts`).
- **Production fail-closed enforcement:** Both `api/llm.ts` and `lib/telecalling/serverAuth.ts` require `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) in production/Vercel.
- **Password policy** (`src/services/auth/passwordPolicy.ts`): Minimum 10 characters (12+ recommended), uppercase, lowercase, digit, special symbol, and disallowlist of predictable terms (`password`, `admin`, `hospital`, `olmera`, `doctor`, `patient`, `123456`, `qwerty`).
- **Session management** (`src/services/auth/sessionManager.ts`): Enforces **HIPAA automatic logoff** (45 CFR § 164.312(a)(2)(iii)) with a **15-minute inactivity timeout**, **2-minute pre-timeout warning**, explicit session extension, and audit logging.
- **Expiring single-use tokens:**
  - Password reset tokens (`issueExpiringResetToken` / `consumeExpiringResetToken`): 24-byte random hex, 15-minute TTL, single-use, `sessionStorage`-scoped (not `localStorage`).
  - Doctor phone OTP (`api/telecalling/doctor-phone.ts`): 6-digit OTP, HMAC-SHA256 hashed with `TELEPHONY_OTP_HMAC_SECRET`, max 3 sends per 10 minutes, max 5 verify attempts.

### 3.2 Role-Based Access Control (RBAC)
Defined in `src/services/auth/rbac.ts` (8 roles, 22 granular permissions):

| Role | Level | Scope |
| --- | --- | --- |
| `super_admin` | 5 | Full network governance, doctor approvals, credit ledger, security & audit export |
| `hospital_director` | 4 | Facility operations, doctors, patients, billing, audit export |
| `chief_medical_officer` | 4 | Clinical governance, doctor onboarding, reports, audit view |
| `hospital_administrator` | 3 | Operations, beds, intake, appointments, billing view |
| `audit_compliance_officer` | 3 | Read-only HIPAA/security audit inspection & export |
| `department_head` | 2 | Department specialists, rosters, appointments, clinical reports |
| `lab_technician` | 2 | `lab:read`, `lab:create_upload`, `reports:clinical` (admin approval required) |
| `pharmacist` | 2 | `pharmacy:read`, `pharmacy:fulfill`, `pharmacy:upload` (admin approval required) |

### 3.3 Firestore & Storage Rules Enforcement
- **Default deny:** Both `firestore.rules` and `storage.rules` end with `allow read, write: if false;`.
- **Active admin verification (hardened in this audit):** Both `firestore.rules` and `storage.rules` verify `admins/{uid}.data.status == 'active'`.
- **Role self-escalation blocks (hardened in this audit):**
  - `users/{userId}`: owners cannot create `isAdmin: true` or arbitrary privileged roles, and cannot modify `role`, `status`, or `isAdmin` on update.
  - `doctors/{doctorId}`: owners cannot modify `role`, `hierarchyRole`, `status`, or `hospital_id` on update.
  - `messages/{msgId}`: `create` requires `request.resource.data.sender_id == request.auth.uid` to prevent sender spoofing.
  - `user_roles/{userId}`: blocks public self-registration for `lab_technician`, `pharmacist`, or admin roles.
- **Immutable append-only ledgers:** `audit_logs`, `a2a_audit_logs`, and `telephony_audit_logs` deny all updates and deletes; `clinical_submissions` denies deletion.
- **Backend-only vaults:** `rate_limits`, `telephony_kms_keys`, `telephony_private_contacts`, `telephony_otp_challenges`, and `telephony_virtual_numbers` deny all client reads and writes.
- **File storage restrictions** (`storage.rules`): Allows only `image/(jpeg|png|webp)|application/pdf`, max 15 MB (`clinical_documents`) / 25 MB (`reports`, `lab_reports`, `pharmacy_docs`), with patient ownership or active staff role checks.
- **Transaction integrity** (`firestore.rules`): Validates positive numeric `base_amount`, non-negative `discount_amount` and `platform_fee`, and exact `amount == base_amount - discount_amount + platform_fee`.

---

## 4. Input Validation, Output Encoding & AI Safety

- **HTML escaping & text sanitization** (`src/services/security/securityControls.ts`): `escapeHtml()`, `sanitizePlainText()` (strips null bytes, `<script>`, `<style>`, inline `on*=` handlers, and `javascript:` URIs), `validateEmailAddress()`, `validateSafeId()`.
- **Injection detection:** `hasSqlOrNoSqlInjectionPattern()` flags SQL DDL/DML and MongoDB-style operators (`$where`, `$ne`, `$gt`, `$regex`).
- **Mobile number validation** (`lib/telecalling/serverAuth.ts`): E.164 / Indian 10-digit carrier prefix check (`6–9`), rejects repeated/sequential dummy numbers.
- **File upload validation** (`src/services/security/securityControls.ts`): Explicit executable/script extension blocklist (`.exe`, `.bat`, `.sh`, `.ps1`, `.js`, `.php`, `.py`, etc.), MIME allowlist, size limits, and **header magic-byte inspection** (JPEG, PNG, GIF, WEBP, `%PDF`, ISO BMFF `ftyp`, WebM EBML, DOCX `PK\x03\x04`, rejecting MZ/ELF/null-byte disguised text files).
- **Server-side pricing enforcement** (`api/payments/verify.ts`): Recomputes base fee, coupon discounts, and platform fee from authoritative server catalog/Firestore; blocks `pay_at_hospital` for teleconsultations.
- **Clinical AI guardrails:**
  - Fixed LLM temperature **`0.1`** enforced server-side (`api/llm.ts`, `api/ai/tools.ts`, `api/ai/summarize.ts`), ignoring client overrides.
  - Strict prompt/payload size limits (`base64Data <= 2MB` on `/api/llm`, `<= 10MB` on `/api/ocr`, `rawText <= 20k chars`, max 5 attachments).
  - External upstream timeouts via `AbortController`: `15s` for OCR/MedGemma & Qdrant, `30s` for Kumo Relational & remote FHIR push.
  - Medical RAG factuality verification (`verifyFactuality`) checks claim grounding and flags unverified dosage numbers.

---

## 5. Protection Against Common Attack Vectors (OWASP Mapping)

| OWASP Category | Control Implemented |
| --- | --- |
| **A01 Broken Access Control** | Default-deny Firestore/Storage rules, Firebase Admin JWT verification, RBAC matrix, `sameHospital()` isolation on `patients`, `appointments`, `clinical_summaries`, `hospital_ai_config`, sender-verified `messages` create |
| **A02 Cryptographic Failures** | AES-256-GCM + ECDH P-256 + PBKDF2-SHA256 (100k), envelope KMS for telephony, no `plain_b64` fallback, constant-time comparisons, HSTS preload |
| **A03 Injection** | Parameterized Firestore/Qdrant/Redis REST calls, `escapeHtml()`, `sanitizePlainText()`, `escapeXml()` for TwiML, SQL/NoSQL pattern detection |
| **A04 Insecure Design** | Senior-doctor approval gate on junior submissions, DDI safety veto in A2A workflow, human-in-the-loop required for OCR/MedGemma (`requiresClinicianReview: true`) |
| **A05 Security Misconfiguration** | Strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `worker-src 'self' blob:`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cache-Control: no-store` on all API routes, `.env`/`.git`/`/scripts` blocked via `vercel.json` 404 rewrites |
| **A06 Vulnerable Components** | Lockfile pinned (`package-lock.json`), minimal dependency footprint (unused packages including `@upstash/redis` removed), regular `npm audit` required |
| **A07 Auth & Session Failures** | Strong password policy, 15-min inactivity logoff, distributed rate limiting (`login`: 8/5m, `otp`: 6/5m, `password_reset`: 5/15m, APIs: 20/1m) failing closed in production |
| **A08 Integrity Failures** | SHA-256 MCP envelope verification, hash-chained A2A audit log, Twilio HMAC-SHA1 webhook check (fail-closed under `production` or `VERCEL=1`), server-verified pricing |
| **A09 Logging & Monitoring** | Sentry Errors + Tracing + Session Replay (masked) + `consoleLoggingIntegration(['warn', 'error'])`, immutable Firestore audit collections, metadata-only server logs |
| **A10 SSRF / External Calls** | Fixed allowlisted upstream URLs (`vision.googleapis.com`, `generativelanguage.googleapis.com`, `api.twilio.com`, configured `QDRANT_URL`/`FHIR_SERVER_BASE_URL`/`MEDGEMMA_API_URL`), explicit request timeouts |

### Serverless API Security Matrix

| Endpoint | Implementation | Auth | CSRF | CORS | Rate Bucket | `nosniff` + `no-store` |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /api/llm` | `api/llm.ts` | Firebase JWT* | Yes | Strict allowlist | `llm` | Yes |
| `POST /api/ai/summarize` | `api/ai/summarize.ts` | Firebase JWT + Doctor RBAC | Yes | Strict allowlist | `summarize` | Yes (verify in deploy) |
| `POST /api/ocr` | `api/ai/tools.ts` (`?tool=ocr`) | Firebase JWT | Yes | Strict allowlist | `ocr` | Yes (hardened) |
| `POST /api/kumo-predict` | `api/ai/tools.ts` (`?tool=kumo-predict`) | Firebase JWT | Yes | Strict allowlist | `kumo` | Yes (hardened) |
| `POST /api/mcp` | `api/integrations.ts` (`?target=mcp`) | Firebase JWT | Yes | Strict allowlist | `mcp` | Yes (hardened) |
| `POST /api/fhir` | `api/integrations.ts` (`?target=fhir`) | Firebase JWT | Yes | Strict allowlist | `fhir` | Yes (hardened) |
| `POST /api/rag` | `api/rag.ts` | Firebase JWT | Yes | Strict allowlist | `rag` | Yes (hardened) |
| `POST /api/payments/verify` | `api/payments/verify.ts` | Firebase JWT* | Yes | Strict allowlist | `payments` | Yes |
| `POST /api/auth/rate-limit` | `api/auth/rate-limit.ts` | Pre-auth | Yes | Strict allowlist | `auth_<action>` | Yes |
| `POST /api/telecalling/*` | `api/telecalling/*.ts` | Bearer JWT / Twilio HMAC | Bearer / HMAC | Strict allowlist | Provider/Firestore | `nosniff` |

*\*Note: `api/llm.ts` and `api/payments/verify.ts` bypass token check only when `VITE_FIREBASE_API_KEY` is unset or contains `Demo`/`placeholder`. Production deployments must always configure real Firebase credentials.*

---

## 6. Secure Configuration Guidelines

1. **Prefix discipline:** Only intentionally public browser identifiers (Firebase client config, `VITE_SENTRY_DSN`, `VITE_SENTRY_RELEASE`, `VITE_RAZORPAY_KEY_ID`) may use the `VITE_` prefix. **Never** prefix secrets, API keys, service accounts, or database tokens with `VITE_`.
2. **Required production server-side environment variables** (store in Vercel / secret manager, never commit `.env`):
   - Firebase Admin: `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`).
   - Distributed Rate Limiting: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`.
   - Vector DB (RAG): `QDRANT_URL`, `QDRANT_API_KEY`, `QDRANT_COLLECTION_KB`, `QDRANT_COLLECTION_PATIENTS`.
   - AI / OCR / Kumo: `NVIDIA_API_KEY_AUTOGEN`, `NVIDIA_API_KEY_MISTRAL`, `GEMINI_API_KEY`, `GOOGLE_VISION_API_KEY`, `MEDGEMMA_API_URL`, `MEDGEMMA_API_KEY`, `NVIDIA_KUMO_API_KEY`.
   - Cryptography & Secrets: `A2A_BROKER_SECRET` (64-hex random), `HOSPITAL_KEY_ENCRYPTION_SECRET` (64-hex random), `TELEPHONY_KMS_MASTER_KEY` (64-hex or 32-byte base64), `TELEPHONY_OTP_HMAC_SECRET`, `TELEPHONY_AUDIT_SALT`.
   - Telephony & Payments: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM`, `RAZORPAY_KEY_SECRET`.
   - Monitoring / Build: `SENTRY_AUTH_TOKEN` (build-time only for source map upload), `ALLOWED_PREVIEW_ORIGINS` (exact HTTPS origins, no wildcards).
3. **Firebase client config hardening:** Public Firebase API keys (`src/lib/firebase.ts`, `mobile_flutter/lib/firebase_options.dart`) are identifiers, not secrets — restrict them in Google Cloud Console by **HTTP referrer** (web), **Android package + SHA-1/SHA-256**, and **iOS bundle ID**, and enable **Firebase App Check** (reCAPTCHA Enterprise / Play Integrity / App Attest).
4. **Immediate secret rotation checklist:** Rotate any API key, token, or credential ever pasted into chat, screenshots, tickets, or logs (including Qdrant, Upstash Redis, Gemini, NVIDIA Kumo, and Sentry tokens) and redeploy with updated Vercel secrets.
5. **Repository hygiene:** `.gitignore` excludes `.env`, `.env.sentry-build-plugin`, `hs_err_pid*.log`, `replay_pid*.log`, `.venv/`, `.freebuff/`, and `mobile_flutter/.widget_preview/`.

---

## 7. Additional Vulnerability Disclosure & Coordinated Advisory Notes

Section **Reporting a Vulnerability** at the top of this document is the canonical disclosure policy. In addition:
- **CVSS / severity grading:** We score vulnerabilities using CVSS v3.1/v4.0 adjusted for real PHI exposure, multi-tenant hospital boundary bypass, and clinical safety impact.
- **Embargo & notification:** Critical fixes affecting external partners (diagnostic labs, pharmacies, or EHR FHIR integrations) are communicated privately to affected administrators prior to public advisory publication.
- **Security.txt (recommended):** Before public launch, publish `public/.well-known/security.txt` pointing to `security@olmera.health`, this policy URL, and an expiry timestamp.

---

## 8. Incident Response Procedures

### Severity & Lifecycle
1. **Detection & Triage:** Alerts originate from Sentry (Errors/Logs/Traces), Firestore/A2A/telephony audit logs, Upstash/Vercel rate-limit spikes (HTTP 429/503/401/403), or external disclosure. Assign an Incident Commander (IC) and classify severity (P0–P3).
2. **Containment:**
   - **Exposed API key / token:** Immediately revoke and rotate at the provider (Qdrant, Upstash, Firebase, NVIDIA, Gemini, Twilio, Razorpay, Sentry) and update Vercel env vars.
   - **Compromised account:** Revoke Firebase refresh tokens (`admin.auth().revokeRefreshTokens(uid)`), set `admins/{uid}.status = 'suspended'` or `user_roles/{uid}.status = 'revoked'` (immediately blocks Firestore and Storage access), and invalidate active sessions.
   - **Active exploit / abusive traffic:** Enable tighter rate limits, remove compromised origin from `ALLOWED_PREVIEW_ORIGINS`, or roll back the Vercel deployment.
   - **Suspected DB tamper:** Snapshot Firestore exports, preserve `audit_logs` / `a2a_audit_logs` / `telephony_audit_logs`, and run `verifyAuditIntegrity()`.
3. **Eradication & Recovery:** Patch root cause, deploy verified fix, verify security gates (`403`/`401`/`429`) and Sentry error telemetry, and re-run Qdrant/Firestore integrity checks.
4. **Regulatory Breach Notification:** Assess whether unsecured PHI was accessed or exfiltrated. Where applicable:
   - **HIPAA Breach Notification Rule:** Notify affected individuals without unreasonable delay and within **60 days** (HHS OCR reporting per threshold).
   - **GDPR Art. 33/34:** Supervisory authority notification within **72 hours** of awareness where required.
   - **India DPDP Act 2023 / CERT-In:** Report reportable cyber incidents per statutory timeline (**6 hours** for CERT-In-mandated incidents).
5. **Post-Incident Review:** Publish a blameless post-mortem within 5 business days detailing timeline, root cause, blast radius, and preventive engineering actions.

---

## 9. Regular Security Audit & Maintenance Requirements

| Cadence | Required Activity |
| --- | --- |
| **Every PR / deploy** | `npm run typecheck`, `npm run build`, `npm run lint`, secret scan, verify `vercel.json` CSP/HSTS headers, verify no `VITE_` prefix on secrets |
| **Monthly** | `npm audit` dependency review, Sentry error/replay privacy spot-check, Upstash/Qdrant access-log review, active admin & staff roster review |
| **Quarterly** | Firestore & Storage rules penetration audit (Firebase Emulator Suite), key & salt rotation (`A2A_BROKER_SECRET`, `TELEPHONY_KMS_MASTER_KEY` re-wrap, API keys), RBAC least-privilege recertification, backup restore & GDPR erasure drill (`delete_patient`) |
| **Annually** | Independent third-party penetration test, HIPAA / GDPR / DPDP / SOC 2 readiness assessment, incident-response tabletop exercise |

---

## 10. Known Residual Gaps & Prioritized Remediation Backlog

These gaps were **verified in the codebase** during this audit and are NOT masked or omitted:

| Priority | Location | Gap Description | Recommended Fix |
| --- | --- | --- | --- |
| **Critical** | `src/components/Chat.tsx:74` | Encrypts chat messages using `appointmentId` as the passphrase — `appointmentId` is a non-secret identifier, not a shared secret, so anyone who knows it can decrypt the envelope. | Migrate to real per-device ECDH P-256 identity key exchange via `e2eeService.generateIdentityKeyPair()` / `deriveSharedSecretKey()` with verified public keys and a backward-compatible read migration for legacy messages. |
| **High** | `firestore.rules` (`medical_reports`, `prescriptions`, `lab_requisitions`, `pharmacy_orders`, `case_notes`, `patient_vitals`, `clinical_submissions`) | `isDoctor()` grants cross-hospital read access without enforcing `sameHospital(resource.data.hospital_id)` or patient assignment. | Backfill `hospital_id` and `assigned_doctor_ids` consistently across all clinical documents, then enforce `sameHospital()` in `firestore.rules`. |
| **High** | `firestore.rules:101` & `src/contexts/AuthContext.tsx:369` | Public signup can write `user_roles/{uid}` with `role: 'doctor'` client-side (note: `isDoctor()` relies on `doctors/{uid}` or custom claims, mitigating direct clinical escalation, but `user_roles` itself should not accept self-claimed `doctor`). | Restrict self-registration in `user_roles` to `role == 'patient'` and assign `doctor` exclusively via Admin SDK after Master Admin credential verification. |
| **High** | `src/services/auth/auditLogger.ts:154` | Client audit logger writes to `security_audit_logs`, which is absent from `firestore.rules` (blocked by default deny-all), uses a non-cryptographic fallback hash (`chk_...`), and records a synthetic `10.24.112.x` IP. | Move security audit writes to a server endpoint / Admin SDK targeting `audit_logs`, capture real server `x-forwarded-for` IP, and fail closed on SHA-256 unavailability. |
| **Medium** | `src/services/clinical/doctorManagementService.ts:733` | Generates static placeholder `accessCode` (`'senior123'` / `'junior123'`) for synced doctor records in local demo state. | Remove static access codes entirely and rely exclusively on Firebase Auth + Admin custom claims. |
| **Medium** | `src/services/ai/a2a/a2aFramework.ts:235` | `resolveBrokerSecret()` falls back to `Math.random()` if neither WebCrypto nor Node `crypto` is available. | Throw `WebCryptoUnavailableError` instead of falling back to non-CSPRNG randomness. |
| **Medium** | `firestore.rules:258` | `notifications` `allow create: if isSignedIn();` permits authenticated users to create notification documents for arbitrary recipients. | Move cross-user notification dispatch behind authenticated serverless functions / Cloud Functions. |
| **Medium** | `src/services/security/securityControls.ts` (`hashPasswordPBKDF2`, `resetTokens`) | `issueExpiringResetToken()` stores tokens in client `sessionStorage` for admin demo flows, and `checkRateLimit()` uses `localStorage` as a UX supplement. | Ensure production password resets exclusively use Firebase Auth OOB links or server-issued hashed tokens; keep `/api/auth/rate-limit` authoritative. |
| **Low** | `api/llm.ts`, `api/payments/verify.ts` | Skips Firebase JWT check only when `VITE_FIREBASE_API_KEY` contains `Demo`/`placeholder`. | Remove demo-bypass condition once all staging/CI environments supply real Firebase keys or test tokens. |
| **Low** | `src/services/security/securityControls.ts` (`hasSqlOrNoSqlInjectionPattern`) & `api/ai/summarize.ts` | Pattern-based injection check is defense-in-depth only (never a substitute for parameterized queries); verify `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` on all `api/ai/summarize.ts` and `api/telecalling/*` responses. | Confirm headers in automated endpoint checks. |
| **Low** | `src/services/tests/` (previously removed) | Automated test suite files were removed per earlier request; ongoing verification currently uses ad-hoc scripts and build/typecheck checks. | Restore dedicated CI security regression tests (rules emulator, auth/CSRF/rate-limit gates, crypto roundtrips). |

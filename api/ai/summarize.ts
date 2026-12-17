/**
 * Olmera Healthcare - Server-Side AI Clinical Summary Endpoint (POST /api/ai/summarize)
 *
 * Security & Compliance:
 * - Browser never calls any AI provider and never receives any API key.
 * - Requires authenticated doctor token, doctor role, patient assignment, and strict hospital_id isolation.
 * - Uses hospital's own encrypted LLM key if configured, else platform key only if hospital plan allows.
 * - Temperature strictly 0 - 0.2, exact server-side system prompt, output heading validation + 1 retry.
 * - Logs ONLY metadata (never patient data, model output, or API keys).
 */

import * as crypto from 'node:crypto';
import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from '../llm.js';

export const CLINICAL_SUMMARY_SYSTEM_PROMPT = `You are Olmera's clinical summarization assistant. You help a licensed doctor prepare for a consultation by summarizing a patient's records. You are NOT a doctor. You never diagnose, prescribe, recommend treatment, or tell the patient what to do.

INPUT
You will receive: patient intake (age, sex, chief complaint, symptoms, duration), past visits, prescriptions, allergies, uploaded report text, and vitals, any of which may be missing.

RULES
1. Use ONLY the information provided. Never invent, assume, or fill gaps from general knowledge.
2. If something is missing, unclear, or contradictory, list it under "Missing / Unclear". Do not guess.
3. Every fact must include its source in brackets, e.g. [Visit 12 Mar], [Lab report], [Intake form].
4. Do not interpret results as diagnoses. You may state values and mark them as outside the reference range only if the report itself marks them.
5. Flag red-flag items for the doctor's review, but phrase them as "for doctor's review", never as conclusions.
6. Keep wording neutral and brief. No reassurance, no advice, no probabilities.
7. Do not include any information that is not relevant to the current visit unless it is an allergy, a chronic condition, or a current medication.
8. If the input is too thin to summarize safely, say so and list what is needed.

OUTPUT FORMAT (use these headings exactly)
- Patient: age, sex
- Chief complaint: one line, in the patient's own words where possible
- Current symptoms: duration, severity, changes [source]
- Relevant history: chronic conditions, past visits, surgeries [source]
- Current medications: name, dose, since when [source]
- Allergies: or "None recorded"
- Recent reports and vitals: key values only [source]
- Red flags for doctor's review: or "None identified in provided data"
- Missing / Unclear: questions the doctor may want to ask
- Footer: "AI-assisted summary. Verify against source records. Doctor to review and approve."

LANGUAGE
Write in English. Keep medical terms standard.`;

export const REQUIRED_SUMMARY_HEADINGS = [
  '- Patient:',
  '- Chief complaint:',
  '- Current symptoms:',
  '- Relevant history:',
  '- Current medications:',
  '- Allergies:',
  '- Recent reports and vitals:',
  '- Red flags for doctor\'s review:',
  '- Missing / Unclear:',
  '- Footer:',
] as const;

export const SUMMARY_REQUIRED_FOOTER =
  'AI-assisted summary. Verify against source records. Doctor to review and approve.';

export type SupportedLlmProvider = 'openai' | 'gemini' | 'anthropic' | 'nvidia';

export interface ClinicalRecordsPayload {
  patientId: string;
  intake?: {
    age?: number | string;
    sex?: string;
    chiefComplaint?: string;
    symptoms?: string;
    duration?: string;
    date?: string;
  };
  pastVisits?: Array<{ date: string; notes: string; provider?: string }>;
  prescriptions?: Array<{ date?: string; name: string; dose?: string; since?: string }>;
  allergies?: string[];
  uploadedReportText?: Array<{ date?: string; title?: string; text: string }>;
  vitals?: Array<{ date?: string; bp?: string; pulse?: string | number; temp?: string; spo2?: string; glucose?: string }>;
}

export interface DoctorAuthorizationContext {
  authenticated: boolean;
  role: string;
  doctorId: string;
  doctorHospitalId: string;
  patientHospitalId?: string;
  isAssignedToPatient: boolean;
}

export interface HospitalAiConfig {
  hospitalId: string;
  plan: 'basic' | 'clinical_pro' | 'enterprise';
  allowPlatformKey: boolean;
  provider?: SupportedLlmProvider;
  model?: string;
  encryptedApiKey?: string;
  monthlyTokenBudget: number;
}

export interface HospitalTokenUsage {
  hospitalId: string;
  tokensUsed: number;
  estimatedCostUsd: number;
  requestCount: number;
  lastUpdatedAt: string;
}

export interface SummaryMetadataLog {
  hospital_id: string;
  doctor_id: string;
  patient_id_ref: string;
  timestamp: string;
  tokens_used: number;
  cost: number;
  status: 'success' | 'rejected' | 'thin_input' | 'validation_failed' | 'error';
}

// In-memory per-hospital usage & metadata log store (reset per cold start; aggregate-safe)
const hospitalUsageStore = new Map<string, HospitalTokenUsage>();
const metadataAuditLogs: SummaryMetadataLog[] = [];

// ---------------------------------------------------------------------------
// 1. AES-256-GCM Server-Side Key Encryption / Decryption
// ---------------------------------------------------------------------------
function deriveEncryptionKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptHospitalApiKey(plainKey: string, secret = process.env.LLM_KEY_ENCRYPTION_SECRET || ''): string {
  if (!secret || secret.length < 16) {
    throw new Error('LLM_KEY_ENCRYPTION_SECRET (min 16 chars) is required for server-side key encryption.');
  }
  const key = deriveEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptHospitalApiKey(
  encryptedPayload: string,
  secret = process.env.LLM_KEY_ENCRYPTION_SECRET || ''
): string {
  if (!secret || secret.length < 16) {
    throw new Error('Server encryption secret not configured.');
  }
  const [ivB64, tagB64, dataB64] = encryptedPayload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed encrypted API key.');
  }
  const key = deriveEncryptionKey(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// ---------------------------------------------------------------------------
// 2. Strict Tenant Isolation & Doctor-Patient Authorization
// ---------------------------------------------------------------------------
export function authorizeDoctorPatientAccess(ctx: DoctorAuthorizationContext): {
  allowed: boolean;
  status: number;
  error?: string;
} {
  if (!ctx.authenticated) {
    return { allowed: false, status: 401, error: 'Authentication required.' };
  }
  if (ctx.role !== 'doctor') {
    return { allowed: false, status: 403, error: 'Access denied: Doctor role required.' };
  }
  if (!ctx.doctorId || !ctx.doctorHospitalId) {
    return { allowed: false, status: 403, error: 'Doctor facility affiliation missing.' };
  }
  if (ctx.patientHospitalId && ctx.patientHospitalId !== ctx.doctorHospitalId) {
    return {
      allowed: false,
      status: 403,
      error: 'Tenant isolation violation: Doctor belongs to a different hospital.',
    };
  }
  if (!ctx.isAssignedToPatient) {
    return {
      allowed: false,
      status: 403,
      error: 'Access denied: Doctor is not assigned to this patient.',
    };
  }
  return { allowed: true, status: 200 };
}

// ---------------------------------------------------------------------------
// 3. Key Selection & Per-Hospital Plan / Budget Checks
// ---------------------------------------------------------------------------
export function resolveHospitalLlmCredentials(
  config: HospitalAiConfig,
  platformKeys: Partial<Record<SupportedLlmProvider, string>>,
  encryptionSecret = process.env.LLM_KEY_ENCRYPTION_SECRET || ''
): { enabled: boolean; provider?: SupportedLlmProvider; model?: string; apiKey?: string; error?: string } {
  const provider: SupportedLlmProvider =
    config.provider ||
    (process.env.AI_DEFAULT_PROVIDER as SupportedLlmProvider) ||
    'nvidia';
  const model =
    config.model ||
    process.env.AI_DEFAULT_MODEL ||
    (provider === 'gemini'
      ? 'gemini-2.0-flash'
      : provider === 'anthropic'
      ? 'claude-3-5-haiku-latest'
      : provider === 'openai'
      ? 'gpt-4o-mini'
      : 'mistralai/mistral-large-4-1t-a52b');

  if (config.encryptedApiKey) {
    try {
      const decrypted = decryptHospitalApiKey(config.encryptedApiKey, encryptionSecret);
      if (decrypted) {
        return { enabled: true, provider, model, apiKey: decrypted };
      }
    } catch {
      return { enabled: false, error: 'AI key decryption failed for this hospital.' };
    }
  }

  const planAllowsPlatform =
    config.allowPlatformKey || config.plan === 'clinical_pro' || config.plan === 'enterprise';
  if (planAllowsPlatform && platformKeys[provider]) {
    return { enabled: true, provider, model, apiKey: platformKeys[provider] };
  }

  return { enabled: false, error: 'AI not enabled for this hospital' };
}

export function getHospitalTokenUsage(hospitalId: string): HospitalTokenUsage {
  return (
    hospitalUsageStore.get(hospitalId) || {
      hospitalId,
      tokensUsed: 0,
      estimatedCostUsd: 0,
      requestCount: 0,
      lastUpdatedAt: new Date().toISOString(),
    }
  );
}

export function getAggregateTokenUsage(): {
  totalTokensUsed: number;
  totalEstimatedCostUsd: number;
  totalRequests: number;
} {
  let totalTokensUsed = 0;
  let totalEstimatedCostUsd = 0;
  let totalRequests = 0;
  for (const entry of hospitalUsageStore.values()) {
    totalTokensUsed += entry.tokensUsed;
    totalEstimatedCostUsd += entry.estimatedCostUsd;
    totalRequests += entry.requestCount;
  }
  return {
    totalTokensUsed,
    totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
    totalRequests,
  };
}

function recordHospitalTokenUsage(hospitalId: string, tokens: number): number {
  const cost = Number(((tokens / 1000) * 0.002).toFixed(6));
  const current = getHospitalTokenUsage(hospitalId);
  const updated: HospitalTokenUsage = {
    hospitalId,
    tokensUsed: current.tokensUsed + tokens,
    estimatedCostUsd: Number((current.estimatedCostUsd + cost).toFixed(6)),
    requestCount: current.requestCount + 1,
    lastUpdatedAt: new Date().toISOString(),
  };
  hospitalUsageStore.set(hospitalId, updated);
  return cost;
}

function recordMetadataLog(entry: SummaryMetadataLog): void {
  metadataAuditLogs.push(entry);
  if (metadataAuditLogs.length > 500) {
    metadataAuditLogs.shift();
  }
}

// ---------------------------------------------------------------------------
// 4. Structured Input Builder, Thin-Input Check & Output Heading Validator
// ---------------------------------------------------------------------------
export function buildStructuredPatientUserMessage(records: ClinicalRecordsPayload): {
  userMessage: string;
  isTooThin: boolean;
} {
  const intake = records.intake || {};
  const hasIntakeDetails = Boolean(
    intake.chiefComplaint?.trim() || intake.symptoms?.trim() || intake.duration?.trim()
  );
  const hasVisits = Boolean(records.pastVisits && records.pastVisits.length > 0);
  const hasRx = Boolean(records.prescriptions && records.prescriptions.length > 0);
  const hasReports = Boolean(
    records.uploadedReportText && records.uploadedReportText.some(r => r.text?.trim())
  );
  const hasVitals = Boolean(records.vitals && records.vitals.length > 0);

  const isTooThin = !hasIntakeDetails && !hasVisits && !hasRx && !hasReports && !hasVitals;

  const sections: string[] = [];
  sections.push(
    `[Intake form${intake.date ? ` ${intake.date}` : ''}]\n` +
      `Age: ${intake.age ?? 'Missing'}\n` +
      `Sex: ${intake.sex || 'Missing'}\n` +
      `Chief complaint: ${intake.chiefComplaint || 'Missing'}\n` +
      `Symptoms: ${intake.symptoms || 'Missing'}\n` +
      `Duration: ${intake.duration || 'Missing'}`
  );

  sections.push(
    `[Past visits]\n` +
      (hasVisits
        ? records.pastVisits!
            .map(v => `- [Visit ${v.date || 'undated'}] ${v.notes}${v.provider ? ` (${v.provider})` : ''}`)
            .join('\n')
        : 'None provided')
  );

  sections.push(
    `[Prescriptions]\n` +
      (hasRx
        ? records.prescriptions!
            .map(
              p =>
                `- [Prescription ${p.date || 'undated'}] ${p.name}${p.dose ? ` ${p.dose}` : ''}${
                  p.since ? ` since ${p.since}` : ''
                }`
            )
            .join('\n')
        : 'None provided')
  );

  sections.push(
    `[Allergies]\n` +
      (records.allergies && records.allergies.length > 0
        ? records.allergies.map(a => `- [Allergy record] ${a}`).join('\n')
        : 'None recorded')
  );

  sections.push(
    `[Uploaded report text]\n` +
      (hasReports
        ? records.uploadedReportText!
            .map(r => `- [${r.title || 'Lab report'}${r.date ? ` ${r.date}` : ''}] ${r.text}`)
            .join('\n')
        : 'None provided')
  );

  sections.push(
    `[Vitals]\n` +
      (hasVitals
        ? records.vitals!
            .map(
              v =>
                `- [Vitals ${v.date || 'undated'}] BP: ${v.bp || 'N/A'}, Pulse: ${
                  v.pulse ?? 'N/A'
                }, Temp: ${v.temp || 'N/A'}, SpO2: ${v.spo2 || 'N/A'}, Glucose: ${v.glucose || 'N/A'}`
            )
            .join('\n')
        : 'None provided')
  );

  return {
    userMessage: sections.join('\n\n'),
    isTooThin,
  };
}

export function buildThinInputSummary(records: ClinicalRecordsPayload): string {
  const age = records.intake?.age ?? 'Missing';
  const sex = records.intake?.sex || 'Missing';
  return [
    `- Patient: ${age}, ${sex}`,
    `- Chief complaint: Input is too thin to summarize safely; no chief complaint provided [Intake form]`,
    `- Current symptoms: Missing — symptom description, duration, and severity are needed [Intake form]`,
    `- Relevant history: None provided`,
    `- Current medications: None provided`,
    `- Allergies: ${records.allergies?.length ? records.allergies.join(', ') : 'None recorded'}`,
    `- Recent reports and vitals: None provided`,
    `- Red flags for doctor's review: None identified in provided data`,
    `- Missing / Unclear: Input is too thin to summarize safely. Needed: chief complaint, symptom duration/severity, past visits, current medications, and baseline vitals.`,
    `- Footer: "${SUMMARY_REQUIRED_FOOTER}"`,
  ].join('\n');
}

export function validateClinicalSummaryOutput(outputText: string): boolean {
  if (!outputText || typeof outputText !== 'string') return false;
  return REQUIRED_SUMMARY_HEADINGS.every(heading => outputText.includes(heading));
}

// ---------------------------------------------------------------------------
// 5. Provider / Model Adapter Layer (Temperature 0 - 0.2)
// ---------------------------------------------------------------------------
export interface LlmAdapterResult {
  text: string;
  tokensUsed: number;
}

export async function callLlmWithAdapter(params: {
  provider: SupportedLlmProvider;
  model: string;
  apiKey: string;
  systemPrompt: string;
  userMessage: string;
  temperature?: number;
}): Promise<LlmAdapterResult> {
  // Fixed clinical temperature (0.1) — cannot be modified by callers
  const temperature = 0.1;

  if (params.provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      params.model
    )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents: [{ parts: [{ text: params.userMessage }] }],
        generationConfig: { temperature, maxOutputTokens: 1024 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini adapter error (${res.status})`);
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const tokensUsed = Number(data?.usageMetadata?.totalTokenCount || Math.ceil((params.userMessage.length + text.length) / 4));
    return { text, tokensUsed };
  }

  if (params.provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 1024,
        temperature,
        system: params.systemPrompt,
        messages: [{ role: 'user', content: params.userMessage }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic adapter error (${res.status})`);
    const data = await res.json();
    const text = data?.content?.[0]?.text || '';
    const tokensUsed = Number(
      (data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0) ||
        Math.ceil((params.userMessage.length + text.length) / 4)
    );
    return { text, tokensUsed };
  }

  // OpenAI or NVIDIA NIM (OpenAI-compatible)
  const endpoint =
    params.provider === 'openai'
      ? 'https://api.openai.com/v1/chat/completions'
      : 'https://integrate.api.nvidia.com/v1/chat/completions';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model: params.model,
      temperature,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userMessage },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${params.provider} adapter error (${res.status})`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  const tokensUsed = Number(
    data?.usage?.total_tokens || Math.ceil((params.userMessage.length + text.length) / 4)
  );
  return { text, tokensUsed };
}

// ---------------------------------------------------------------------------
// 6. Firebase Token & Firestore Assignment Lookup (Server-Side)
// ---------------------------------------------------------------------------
async function verifyFirebaseDoctorContext(
  idToken: string,
  patientId: string
): Promise<DoctorAuthorizationContext> {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId || !idToken) {
    return {
      authenticated: false,
      role: '',
      doctorId: '',
      doctorHospitalId: '',
      isAssignedToPatient: false,
    };
  }

  let uid = '';
  try {
    const verified = await verifyFirebaseIdTokenLocally(idToken);
    uid = verified?.uid || '';
  } catch (err: any) {
    console.error('[api/ai/summarize] Firebase ID token verification failed:', err?.code || err?.message || err);
    uid = '';
  }
  if (!uid) {
    return {
      authenticated: false,
      role: '',
      doctorId: '',
      doctorHospitalId: '',
      isAssignedToPatient: false,
    };
  }

  const firestoreBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents`;
  const authHeaders = { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' };

  // Query doctor document for uid
  const doctorQueryRes = await fetch(`${firestoreBase}:runQuery`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'doctors' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'user_id' },
            op: 'EQUAL',
            value: { stringValue: uid },
          },
        },
        limit: 1,
      },
    }),
  });

  if (!doctorQueryRes.ok) {
    return {
      authenticated: true,
      role: '',
      doctorId: '',
      doctorHospitalId: '',
      isAssignedToPatient: false,
    };
  }

  const doctorRows = (await doctorQueryRes.json()) as Array<{ document?: { name: string; fields?: any } }>;
  const doctorDoc = doctorRows.find(r => r.document)?.document;
  if (!doctorDoc) {
    return {
      authenticated: true,
      role: 'patient',
      doctorId: '',
      doctorHospitalId: '',
      isAssignedToPatient: false,
    };
  }

  const doctorId = doctorDoc.name.split('/').pop() || '';
  const doctorHospitalId = String(doctorDoc.fields?.hospital_id?.stringValue || '').trim();
  if (!doctorHospitalId) {
    return {
      authenticated: true,
      role: 'doctor',
      doctorId,
      doctorHospitalId: '',
      isAssignedToPatient: false,
    };
  }

  // Fetch patient document to verify hospital_id isolation
  let patientHospitalId: string | undefined;
  const patientRes = await fetch(`${firestoreBase}/patients/${encodeURIComponent(patientId)}`, {
    headers: authHeaders,
  });
  if (patientRes.ok) {
    const patientDoc = await patientRes.json();
    patientHospitalId = patientDoc?.fields?.hospital_id?.stringValue;
  }

  // Verify doctor is assigned to this patient via appointments
  const apptQueryRes = await fetch(`${firestoreBase}:runQuery`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'appointments' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'doctor_id' },
                  op: 'EQUAL',
                  value: { stringValue: doctorId },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'patient_id' },
                  op: 'EQUAL',
                  value: { stringValue: patientId },
                },
              },
            ],
          },
        },
        limit: 1,
      },
    }),
  });

  let isAssignedToPatient = false;
  if (apptQueryRes.ok) {
    const apptRows = (await apptQueryRes.json()) as Array<{ document?: any }>;
    isAssignedToPatient = apptRows.some(r => Boolean(r.document));
  }

  return {
    authenticated: true,
    role: 'doctor',
    doctorId,
    doctorHospitalId,
    patientHospitalId,
    isAssignedToPatient,
  };
}

export function parseFirestoreHospitalAiConfig(
  hospitalId: string,
  fields: Record<string, any> | undefined
): HospitalAiConfig {
  const defaultConfig: HospitalAiConfig = {
    hospitalId,
    plan: (process.env.AI_DEFAULT_HOSPITAL_PLAN as HospitalAiConfig['plan']) || 'clinical_pro',
    allowPlatformKey: process.env.AI_ALLOW_PLATFORM_KEY !== 'false',
    provider: (process.env.AI_DEFAULT_PROVIDER as SupportedLlmProvider) || undefined,
    model: process.env.AI_DEFAULT_MODEL || undefined,
    encryptedApiKey: process.env.HOSPITAL_ENCRYPTED_LLM_KEY || undefined,
    monthlyTokenBudget: Number(process.env.AI_HOSPITAL_MONTHLY_TOKEN_BUDGET || 500_000),
  };

  if (!fields) return defaultConfig;

  const planRaw = fields.plan?.stringValue;
  const plan: HospitalAiConfig['plan'] =
    planRaw === 'basic' || planRaw === 'clinical_pro' || planRaw === 'enterprise'
      ? planRaw
      : defaultConfig.plan;

  const allowPlatformVal =
    fields.allowPlatformKey?.booleanValue ?? fields.allow_platform_key?.booleanValue;
  const providerRaw = fields.provider?.stringValue as SupportedLlmProvider | undefined;
  const modelRaw = fields.model?.stringValue;
  const encryptedRaw =
    fields.encryptedApiKey?.stringValue ?? fields.encrypted_api_key?.stringValue;
  const budgetRaw = Number(
    fields.monthlyTokenBudget?.integerValue ??
      fields.monthlyTokenBudget?.doubleValue ??
      fields.monthly_token_budget?.integerValue ??
      fields.monthly_token_budget?.doubleValue
  );

  return {
    hospitalId,
    plan,
    allowPlatformKey: typeof allowPlatformVal === 'boolean' ? allowPlatformVal : defaultConfig.allowPlatformKey,
    provider: providerRaw || defaultConfig.provider,
    model: modelRaw || defaultConfig.model,
    encryptedApiKey: encryptedRaw || defaultConfig.encryptedApiKey,
    monthlyTokenBudget: Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : defaultConfig.monthlyTokenBudget,
  };
}

export async function loadHospitalAiConfig(
  hospitalId: string,
  idToken: string
): Promise<HospitalAiConfig> {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  if (projectId && projectId !== 'your-project-id' && idToken) {
    try {
      const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/databases/(default)/documents/hospital_ai_config/${encodeURIComponent(hospitalId)}`;
      const res = await fetch(firestoreUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (res.ok) {
        const docData = await res.json();
        return parseFirestoreHospitalAiConfig(hospitalId, docData?.fields);
      }
    } catch {
      // Fall back to default env config if Firestore lookup fails
    }
  }
  return parseFirestoreHospitalAiConfig(hospitalId, undefined);
}

// ---------------------------------------------------------------------------
// 7. HTTP Handler (POST /api/ai/summarize)
// ---------------------------------------------------------------------------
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

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const csrfCheck = validateDoubleSubmitCsrf(req);
  if (!csrfCheck.valid) {
    return res.status(403).json({ error: csrfCheck.error || 'Missing or invalid CSRF token.' });
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'ai_summarize', undefined, 15, 60_000);
    if (rateStatus.limited) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please wait before retrying.' });
    }
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  let body: Record<string, any>;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as Record<string, any>) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid request body: malformed JSON.' });
  }

  const authHeader = String(req.headers?.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const records = body.records as ClinicalRecordsPayload | undefined;
  const patientId = String(records?.patientId || body.patientId || '').trim();

  if (!patientId) {
    return res.status(400).json({ error: 'Patient reference is required.' });
  }

  const authCtx = await verifyFirebaseDoctorContext(idToken, patientId);
  const access = authorizeDoctorPatientAccess(authCtx);
  if (!access.allowed) {
    recordMetadataLog({
      hospital_id: authCtx.doctorHospitalId || 'unknown',
      doctor_id: authCtx.doctorId || 'unknown',
      patient_id_ref: patientId.slice(-8),
      timestamp: new Date().toISOString(),
      tokens_used: 0,
      cost: 0,
      status: 'rejected',
    });
    return res.status(access.status).json({ error: access.error });
  }

  // Hospital AI configuration (loaded from Firestore `hospital_ai_config/{hospitalId}`) & budget check
  const hospitalConfig = await loadHospitalAiConfig(authCtx.doctorHospitalId, idToken);

  const currentUsage = getHospitalTokenUsage(hospitalConfig.hospitalId);
  if (currentUsage.tokensUsed >= hospitalConfig.monthlyTokenBudget) {
    return res.status(429).json({ error: 'Hospital monthly AI token budget reached.' });
  }

  const creds = resolveHospitalLlmCredentials(hospitalConfig, {
    nvidia: process.env.NVIDIA_API_KEY_MISTRAL || process.env.NVIDIA_API_KEY_AUTOGEN,
    openai: process.env.OPENAI_API_KEY,
    gemini: process.env.GEMINI_API_KEY,
    anthropic: process.env.ANTHROPIC_API_KEY,
  });

  if (!creds.enabled || !creds.apiKey || !creds.provider || !creds.model) {
    return res.status(403).json({ error: creds.error || 'AI not enabled for this hospital' });
  }

  const { userMessage, isTooThin } = buildStructuredPatientUserMessage(records || { patientId });
  if (isTooThin) {
    const thinSummary = buildThinInputSummary(records || { patientId });
    recordMetadataLog({
      hospital_id: authCtx.doctorHospitalId,
      doctor_id: authCtx.doctorId,
      patient_id_ref: patientId.slice(-8),
      timestamp: new Date().toISOString(),
      tokens_used: 0,
      cost: 0,
      status: 'thin_input',
    });
    return res.status(200).json({
      summary: thinSummary,
      thinInput: true,
      tokensUsed: 0,
      hospitalUsage: getHospitalTokenUsage(authCtx.doctorHospitalId),
    });
  }

  // Call provider adapter (low temperature 0.1) + validate output headings with 1 retry
  let totalTokens = 0;
  let finalText = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await callLlmWithAdapter({
        provider: creds.provider,
        model: creds.model,
        apiKey: creds.apiKey,
        systemPrompt: CLINICAL_SUMMARY_SYSTEM_PROMPT,
        userMessage,
        temperature: 0.1,
      });
      totalTokens += result.tokensUsed;
      if (validateClinicalSummaryOutput(result.text)) {
        finalText = result.text;
        break;
      }
    } catch {
      if (attempt === 1) {
        recordMetadataLog({
          hospital_id: authCtx.doctorHospitalId,
          doctor_id: authCtx.doctorId,
          patient_id_ref: patientId.slice(-8),
          timestamp: new Date().toISOString(),
          tokens_used: totalTokens,
          cost: 0,
          status: 'error',
        });
        return res.status(502).json({ error: 'Upstream AI provider error while summarizing records.' });
      }
    }
  }

  if (!finalText) {
    recordMetadataLog({
      hospital_id: authCtx.doctorHospitalId,
      doctor_id: authCtx.doctorId,
      patient_id_ref: patientId.slice(-8),
      timestamp: new Date().toISOString(),
      tokens_used: totalTokens,
      cost: 0,
      status: 'validation_failed',
    });
    return res.status(502).json({
      error: 'Generated clinical summary did not match required structure. Please regenerate.',
    });
  }

  const cost = recordHospitalTokenUsage(authCtx.doctorHospitalId, totalTokens);
  recordMetadataLog({
    hospital_id: authCtx.doctorHospitalId,
    doctor_id: authCtx.doctorId,
    patient_id_ref: patientId.slice(-8),
    timestamp: new Date().toISOString(),
    tokens_used: totalTokens,
    cost,
    status: 'success',
  });

  return res.status(200).json({
    summary: finalText,
    thinInput: false,
    tokensUsed: totalTokens,
    hospitalUsage: getHospitalTokenUsage(authCtx.doctorHospitalId),
  });
}

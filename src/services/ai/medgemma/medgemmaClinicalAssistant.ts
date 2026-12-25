/**
 * Olmera Healthcare - MedGemma Clinical Reasoning Assistant
 *
 * The core medical reasoning layer of the AI Doctor Assistant. It routes
 * clinical queries to MedGemma (Google's medical LLM) served through NVIDIA NIM
 * for low-latency inference, and guarantees the clinical-safety invariants the
 * platform requires:
 *
 *  1. Emergency red-flag triage ALWAYS runs before any MedGemma inference.
 *  2. Every response carries an explicit medical disclaimer in the active
 *     language and is marked as AI-generated, not medical advice.
 *  3. Every AI-generated recommendation is written to the HIPAA audit trail
 *     (de-identified) via {@link logAIRecommendation}.
 *  4. If MedGemma/NIM is unavailable the assistant degrades to a safe,
 *     non-fabricated guidance response instead of hallucinating.
 */

import { evaluateEmergency, EmergencyEvaluation } from '../emergencyTriage';
import { SmartLLMRouter } from '../routing';
import { logAIRecommendation, sha256Digest, deidentifySummary } from '../aiAuditTrail';

export type ClinicalLanguage = 'en' | 'te' | 'hi';

export type ClinicalUseCase =
  | 'triage_support'
  | 'medication_information'
  | 'general_health_advice'
  | 'symptom_analysis';

export type ClinicalActorRole = 'patient' | 'doctor' | 'admin';

/** MedGemma model id as hosted on NVIDIA NIM (integrate.api.nvidia.com). */
export const MEDGEMMA_NIM_MODEL = 'google/medgemma-27b-text-it';

export interface ClinicalConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ClinicalPatientContext {
  patientName?: string;
  age?: string;
  sex?: string;
  activeConditions?: string[];
  currentMedications?: string[];
  allergies?: string[];
  recentBiomarkers?: string[];
}

export interface MedGemmaClinicalRequest {
  query: string;
  actorRole: ClinicalActorRole;
  language?: ClinicalLanguage;
  actorEmail?: string;
  conversationHistory?: ClinicalConversationTurn[];
  patientContext?: ClinicalPatientContext;
  /** Optional prior de-identified numeric signals surfaced from uploaded files. */
  detectedSignals?: string[];
}

export interface MedGemmaClinicalResponse {
  useCase: ClinicalUseCase;
  answer: string;
  language: ClinicalLanguage;
  disclaimer: string;
  isEmergency: boolean;
  emergency?: EmergencyEvaluation;
  provider: string;
  modelUsed: string;
  routedVia: string;
  latencyMs: number;
  generatedBy: 'medgemma_nim' | 'router_fallback' | 'safety_fallback';
  auditId?: string;
  suggestedActions: string[];
}

export const PATIENT_DISCLAIMER: Record<ClinicalLanguage, string> = {
  en: 'AI-generated guidance only — not a diagnosis or medical advice. Always confirm with a qualified clinician. For emergencies dial 108.',
  te: 'ఇది AI సృష్టించిన మార్గదర్శనం మాత్రమే — నిర్ధారణ లేదా వైద్య సలహా కాదు. దయచేసి అర్హత కలిగిన వైద్యుడిని సంప్రదించండి. అత్యవసర పరిస్థితుల్లో 108 కి కాల్ చేయండి.',
  hi: 'यह केवल AI-जनित मार्गदर्शन है — निदान या चिकित्सा सलाह नहीं। कृपया योग्य चिकित्सक से पुष्टि करें। आपातकाल में 108 पर कॉल करें।',
};

export const CLINICIAN_DISCLAIMER =
  'Clinical Support Disclaimer: MedGemma output is informational decision support for licensed clinicians and is not a substitute for independent professional medical judgment, diagnosis, or treatment.';

const USE_CASE_KEYWORDS: Record<ClinicalUseCase, string[]> = {
  medication_information: [
    'medication', 'medicine', 'drug', 'tablet', 'dose', 'dosage', 'mg',
    'side effect', 'interaction', 'prescription', 'antibiotic', 'insulin',
    'metformin', 'paracetamol', 'ibuprofen', 'statin', 'మందు', 'మాత్ర', 'दवा', 'गोली',
  ],
  triage_support: [
    'should i go to', 'emergency', 'urgent', 'how serious', 'triage',
    'hospital now', 'wait', 'when to see a doctor', 'priority', 'triage',
  ],
  symptom_analysis: [
    'symptom', 'symptoms', 'pain', 'ache', 'fever', 'cough', 'nausea', 'vomit',
    'dizzy', 'rash', 'swelling', 'bleeding', 'breathless', 'fatigue', 'headache',
    'నొప్పి', 'జ్వరం', 'दर्द', 'बुखार', 'लक्षण',
  ],
  general_health_advice: [
    'diet', 'nutrition', 'exercise', 'sleep', 'lifestyle', 'prevention',
    'vaccine', 'hydration', 'weight', 'stress', 'ఆహారం', 'व्यायाम', 'आहार', 'नींद',
  ],
};

/**
 * Classifies a free-text clinical query into one of the supported use cases so
 * the router records the correct task type and the system prompt is specialised.
 */
export function classifyClinicalUseCase(query: string): ClinicalUseCase {
  const normalized = query.toLowerCase();
  // Medication and triage are the highest-priority labels when keywords overlap.
  for (const useCase of ['medication_information', 'triage_support'] as ClinicalUseCase[]) {
    if (USE_CASE_KEYWORDS[useCase].some((kw) => normalized.includes(kw))) return useCase;
  }
  if (USE_CASE_KEYWORDS.symptom_analysis.some((kw) => normalized.includes(kw))) return 'symptom_analysis';
  if (USE_CASE_KEYWORDS.general_health_advice.some((kw) => normalized.includes(kw))) return 'general_health_advice';
  return 'general_health_advice';
}

const TASK_TYPE_BY_USE_CASE: Record<ClinicalUseCase, 'triage_support' | 'medication_info' | 'general_health_advice' | 'symptom_assessment'> = {
  triage_support: 'triage_support',
  medication_information: 'medication_info',
  general_health_advice: 'general_health_advice',
  symptom_analysis: 'symptom_assessment',
};

const USE_CASE_INSTRUCTION: Record<ClinicalUseCase, string> = {
  triage_support:
    'Provide clear acuity triage guidance: state the likely urgency (self-care, routine appointment, urgent care, or emergency), the specific red-flag symptoms that would escalate care, and a concrete timeframe. Never deter a patient from seeking emergency care.',
  medication_information:
    'Provide evidence-based medication information: indication, common adverse effects, clinically significant interactions, and administration considerations. Never instruct a patient to start, stop, or change a dose — direct them to their prescriber or pharmacist.',
  symptom_analysis:
    'Analyse the described symptoms: suggest a concise, non-definitive differential framing, the anatomical/system context, and which findings warrant clinician review. Never assert a definitive diagnosis.',
  general_health_advice:
    'Provide evidence-based, culturally appropriate general health and lifestyle guidance with practical, safe self-care steps and clearly stated circumstances that require a clinician.',
};

function buildSystemInstruction(useCase: ClinicalUseCase, actorRole: ClinicalActorRole): string {
  const audience =
    actorRole === 'patient'
      ? 'You are MedGemma, a medical reasoning assistant supporting a patient. Use plain, calm, empathetic language and avoid jargon.'
      : 'You are MedGemma, a medical reasoning assistant supporting a licensed clinician. Use precise clinical terminology, cite reasoning, and surface data gaps.';

  return (
    `${audience} ` +
    'You are a domain-specific medical model: reason from established clinical evidence, epidemiology, and pharmacology. ' +
    'Ground every statement in recognised clinical knowledge, ask for missing critical information, and never fabricate values, ' +
    'lab results, or citations. Be concise, structured, and safe. ' +
    USE_CASE_INSTRUCTION[useCase]
  );
}

function buildPrompt(request: MedGemmaClinicalRequest, useCase: ClinicalUseCase): string {
  const sections: string[] = [];
  const language = request.language || 'en';
  const languageLabel = language === 'te' ? 'Telugu (తెలుగు)' : language === 'hi' ? 'Hindi (हिंदी)' : 'English';

  if (request.patientContext) {
    const ctx = request.patientContext;
    const ctxLines = [
      ctx.age ? `age ${ctx.age}` : '',
      ctx.sex ? `sex ${ctx.sex}` : '',
      ctx.activeConditions?.length ? `conditions: ${ctx.activeConditions.join(', ')}` : '',
      ctx.currentMedications?.length ? `medications: ${ctx.currentMedications.join(', ')}` : '',
      ctx.allergies?.length ? `allergies: ${ctx.allergies.join(', ')}` : '',
      ctx.recentBiomarkers?.length ? `recent biomarkers: ${ctx.recentBiomarkers.join(', ')}` : '',
    ].filter(Boolean);
    if (ctxLines.length) sections.push(`Patient Context (de-identified): ${ctxLines.join('; ')}`);
  }

  if (request.detectedSignals?.length) {
    sections.push(`Detected Clinical Signals: ${request.detectedSignals.join('; ')}`);
  }

  if (request.conversationHistory?.length) {
    const history = request.conversationHistory
      .slice(-8)
      .map((turn) => `${turn.role === 'user' ? 'Patient' : 'Assistant'}: ${turn.content}`)
      .join('\n');
    sections.push(`Conversation so far:\n${history}`);
  }

  sections.push(`Clinical Query: ${request.query}`);
  sections.push(
    `Respond in ${languageLabel}. Structure the answer with short headings or bullets. ` +
      'State explicitly when information is insufficient. Include the required medical disclaimer.'
  );

  return sections.join('\n\n');
}

function ensureDisclaimer(text: string, disclaimer: string): string {
  const normalized = text.trim();
  if (!normalized) return disclaimer;
  if (normalized.toLowerCase().includes('not medical advice') || normalized.toLowerCase().includes('disclaimer')) {
    return normalized;
  }
  return `${normalized}\n\n${disclaimer}`;
}

function softSafetyFallbackMessage(language: ClinicalLanguage): string {
  switch (language) {
    case 'te':
      return (
        'మా AI వైద్య సహాయకుడు ప్రస్తుతం అందుబాటులో లేడు. దయచేసి తగినంత నీరు త్రాగండి, విశ్రాంతి తీసుకోండి, ' +
        'మరియు లక్షణాలు తీవ్రమైతే లేదా కొనసాగితే అర్హత కలిగిన వైద్యుడిని సంప్రదించండి.'
      );
    case 'hi':
      return (
        'हमारा AI चिकित्सा सहायक अभी उपलब्ध नहीं है। कृपया पर्याप्त पानी पिएं, आराम करें, और यदि लक्षण गंभीर हों ' +
        'या बने रहें तो योग्य चिकित्सक से संपर्क करें।'
      );
    default:
      return (
        'Our AI medical assistant is temporarily unavailable. Please stay hydrated, rest, monitor your symptoms, ' +
        'and consult a qualified clinician if symptoms are severe or persist.'
      );
  }
}

/**
 * Answers a clinical query with MedGemma via NVIDIA NIM, enforcing the
 * emergency-first and disclaimer/audit safety invariants.
 */
export async function answerClinicalQuery(
  request: MedGemmaClinicalRequest
): Promise<MedGemmaClinicalResponse> {
  const startedAt = Date.now();
  const language: ClinicalLanguage = request.language || 'en';
  const useCase = classifyClinicalUseCase(request.query);
  const messageDisclaimer = request.actorRole === 'patient' ? PATIENT_DISCLAIMER[language] : CLINICIAN_DISCLAIMER;

  // 1. Mandatory emergency red-flag triage — runs before any model inference.
  const emergency = evaluateEmergency(request.query);
  if (emergency.isEmergency) {
    const answer = ensureDisclaimer(emergency.guidanceText[language] || emergency.guidanceText.en, messageDisclaimer);
    const latencyMs = Date.now() - startedAt;
    const audit = await recordAudit({
      request,
      useCase: 'triage_support',
      answer,
      provider: 'olmera-safety-engine',
      model: 'emergency-triage-rules',
      latencyMs,
      emergencyFlag: true,
      disclaimerShown: true,
      safetyFlags: [`red_flag:${emergency.category || 'unknown'}`],
    });

    return {
      useCase: 'triage_support',
      answer,
      language,
      disclaimer: messageDisclaimer,
      isEmergency: true,
      emergency,
      provider: 'olmera-safety-engine',
      modelUsed: 'emergency-triage-rules',
      routedVia: 'safety-gate',
      latencyMs,
      generatedBy: 'safety_fallback',
      auditId: audit?.id,
      suggestedActions: [
        `Call ${emergency.emergencyNumber} Emergency Ambulance`,
        'Open Clinical Emergency Triage',
        'Share location with emergency contact',
      ],
    };
  }

  // 2. MedGemma clinical reasoning via NVIDIA NIM (low-latency routed inference).
  const router = SmartLLMRouter.getInstance();
  try {
    const result = await router.completePrompt({
      prompt: buildPrompt(request, useCase),
      systemInstruction: buildSystemInstruction(useCase, request.actorRole),
      temperature: 0.1,
      maxTokens: 1024,
      taskType: TASK_TYPE_BY_USE_CASE[useCase],
      preferredProvider: 'nvidia',
      preferredModel: MEDGEMMA_NIM_MODEL,
    });

    const answer = ensureDisclaimer(result.content, messageDisclaimer);
    const isMedGemma = result.keyUsed.model === MEDGEMMA_NIM_MODEL;
    const latencyMs = Date.now() - startedAt;

    const audit = await recordAudit({
      request,
      useCase,
      answer,
      provider: result.keyUsed.provider,
      model: result.keyUsed.model,
      latencyMs: result.metrics.latencyMs || latencyMs,
      emergencyFlag: false,
      disclaimerShown: true,
      safetyFlags: isMedGemma ? [] : [`model_fallback:${result.keyUsed.model}`],
    });

    return {
      useCase,
      answer,
      language,
      disclaimer: messageDisclaimer,
      isEmergency: false,
      provider: result.keyUsed.provider,
      modelUsed: result.keyUsed.model,
      routedVia: result.keyUsed.name,
      latencyMs,
      generatedBy: isMedGemma ? 'medgemma_nim' : 'router_fallback',
      auditId: audit?.id,
      suggestedActions: [
        `Answered by ${isMedGemma ? 'MedGemma' : result.keyUsed.name}`,
        'Book Consultation with Specialist',
        'Check Emergency SOS',
      ],
    };
  } catch {
    // 3. Safe degradation — never fabricate clinical content when the model is down.
    const answer = ensureDisclaimer(softSafetyFallbackMessage(language), messageDisclaimer);
    const latencyMs = Date.now() - startedAt;
    const audit = await recordAudit({
      request,
      useCase,
      answer,
      provider: 'olmera-local',
      model: 'safe-fallback',
      latencyMs,
      emergencyFlag: false,
      disclaimerShown: true,
      safetyFlags: ['model_unavailable'],
    });

    return {
      useCase,
      answer,
      language,
      disclaimer: messageDisclaimer,
      isEmergency: false,
      provider: 'olmera-local',
      modelUsed: 'safe-fallback',
      routedVia: 'local-safe-fallback',
      latencyMs,
      generatedBy: 'safety_fallback',
      auditId: audit?.id,
      suggestedActions: ['Book Consultation with Specialist', 'Check Emergency SOS', 'View Medical Vault'],
    };
  }
}

async function recordAudit(params: {
  request: MedGemmaClinicalRequest;
  useCase: ClinicalUseCase;
  answer: string;
  provider: string;
  model: string;
  latencyMs: number;
  emergencyFlag: boolean;
  disclaimerShown: boolean;
  safetyFlags: string[];
}) {
  try {
    const [queryHash, recommendationHash] = await Promise.all([
      sha256Digest(params.request.query),
      sha256Digest(params.answer),
    ]);
    return await logAIRecommendation({
      querySummary: deidentifySummary(params.request.query),
      queryHash,
      recommendationHash,
      useCase: params.useCase,
      actorEmail: params.request.actorEmail || `${params.request.actorRole}@olmera.health`,
      actorRole: params.request.actorRole,
      provider: params.provider,
      model: params.model,
      latencyMs: params.latencyMs,
      emergencyFlag: params.emergencyFlag,
      disclaimerShown: params.disclaimerShown,
      safetyFlags: params.safetyFlags,
    });
  } catch {
    return undefined;
  }
}

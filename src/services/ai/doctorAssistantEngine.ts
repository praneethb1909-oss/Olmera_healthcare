/**
 * Olmera Healthcare - AI Doctor Assistant Engine
 *
 * Provides:
 * 1. Multi-format clinical file validation, metadata/text extraction (images, videos, documents, PDFs)
 * 2. AES-256-GCM encryption at rest for sensitive uploaded clinical artifacts
 * 3. Cross-file clinical correlation & biomarker extraction
 * 4. Deep research synthesis + gap detection + targeted follow-up question generation
 */

import { auth } from '../../lib/firebase';
import {
  DetectedFileType,
  decryptSensitivePayload,
  encryptSensitivePayload,
  getOrCreateCsrfToken,
  sanitizePlainText,
  validateUploadedFile,
} from '../security/securityControls';
import { logAIRecommendation, sha256Digest, deidentifySummary } from './aiAuditTrail';
import { medicalRagService } from './rag/medicalRagService';
import {
  langsmithService,
  containsUnredactedPii,
  scrubStringForTelemetry,
} from './observability/langsmithService';
import {
  DEFAULT_MODEL_CONFIGURATION,
  resolveExecutionPlan,
  validateModelConfiguration,
  type ExecutionStep,
  type ModelConfiguration,
} from './llm/modelSelectionService';
import { reliabilityScore } from './training/trainingAggregation';
import { captureTrainingSample } from './training/trainingRecorder';
import { getActiveParameters, maybeTriggerTrainingRun } from './training/continuousTrainingPipeline';

export type ClinicalFileCategory = 'image' | 'video' | 'document' | 'pdf';

export interface ClinicalUploadProgress {
  fileName: string;
  progress: number; // 0-100
  stage: 'validating' | 'extracting' | 'encrypting' | 'complete' | 'error';
  error?: string;
}

export interface DoctorAssistantFile {
  id: string;
  name: string;
  mimeType: string;
  category: ClinicalFileCategory;
  detectedType?: DetectedFileType;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByEmail: string;
  extractedText: string;
  transcript?: string;
  textPreview: string;
  mediaMetadata?: {
    width?: number;
    height?: number;
    durationSec?: number;
    pageCount?: number;
  };
  encryptedPayload: string;
  isEncrypted: true;
  /** Preview thumbnail/dataUrl kept only for small images in active session */
  thumbnailUrl?: string;
}

export interface AbnormalClinicalSignal {
  marker: string;
  value: string;
  severity: 'high' | 'low' | 'critical' | 'attention';
  context: string;
}

export interface FollowUpQuestion {
  id: string;
  question: string;
  rationale: string;
  suggestions: string[];
}

export interface DifferentialDiagnosis {
  condition: string;
  likelihood: 'High' | 'Moderate' | 'Low';
  rationale: string;
}

export interface ClinicalReference {
  title: string;
  source: string;
  relevance: string;
}

export interface ClinicalValidationResult {
  guidelineAligned: boolean;
  privacyCompliant: boolean;
  citationsVerified: boolean;
  noFiller: boolean;
  warnings: string[];
}

export interface DeepResearchAnalysis {
  executiveSummary: string;
  clinicalInsights: string[];
  differentialDiagnoses: DifferentialDiagnosis[];
  treatmentRecommendations: string[];
  citations: ClinicalReference[];
  validationChecks: ClinicalValidationResult;
  fileInsights: Array<{
    fileName: string;
    category: ClinicalFileCategory;
    keyFindings: string[];
  }>;
  crossFileCorrelations: string[];
  abnormalSignals: AbnormalClinicalSignal[];
  researchSynthesis: string[];
  dataGaps: string[];
  followUpQuestions: FollowUpQuestion[];
  disclaimer: string;
  generatedBy: 'llm_proxy' | 'clinical_research_engine' | 'conversation';
  modelUsed?: string;
  /** Model id that produced the final answer. */
  answerModelId?: string;
  /** Model ids attempted (in order) before an answer was produced. */
  attemptedModels?: string[];
  auditId?: string;
  traceId?: string;
  latencyMs: number;
}

export const CLINICAL_DISCLAIMER =
  'Clinical Support Disclaimer: This AI analysis provides informational synthesis to assist licensed clinicians and is not a substitute for independent professional medical judgment, diagnosis, or treatment.';

/**
 * Hard presentation limits that keep AI Doctor Assistant output concise.
 * Every generated field is condensed to these bounds so clinicians receive
 * short, scannable, actionable content instead of long narrative passages.
 */
export const RESPONSE_LIMITS = {
  summaryChars: 300,
  bulletChars: 140,
  insightCount: 3,
  differentialCount: 3,
  treatmentCount: 3,
  correlationCount: 2,
  assetCount: 3,
  gapCount: 3,
  followUpCount: 2,
} as const;

/** Collapses whitespace and truncates a string at the nearest word boundary. */
function condenseText(value: string, maxChars: number): string {
  const collapsed = String(value || '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  const slice = collapsed.slice(0, maxChars);
  const cut = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('; '), slice.lastIndexOf(' '));
  const head = (cut > maxChars * 0.5 ? slice.slice(0, cut) : slice).trim();
  return `${head.replace(/[,;:.-]+$/, '')}…`;
}

/** Condenses each entry and caps the list length. */
function condenseList(items: string[], maxItems: number, maxChars: number): string[] {
  return items
    .slice(0, maxItems)
    .map((item) => condenseText(item, maxChars))
    .filter((item) => item.length > 0);
}

/**
 * Extracts readable text operators and page counts from raw PDF bytes.
 */
export function extractTextFromPdfBytes(bytes: Uint8Array): { text: string; pageCount: number } {
  let raw = '';
  try {
    raw = new TextDecoder('latin1').decode(bytes);
  } catch {
    return { text: '', pageCount: 1 };
  }

  const pageMatches = raw.match(/\/Type\s*\/Page\b/g);
  const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1);

  const collected: string[] = [];
  const literalRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = literalRegex.exec(raw)) !== null && collected.length < 400) {
    const cleaned = match[1]
      .replace(/\\n/g, ' ')
      .replace(/\\r/g, ' ')
      .replace(/\\t/g, ' ')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\')
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 3 && /[a-zA-Z0-9]/.test(cleaned)) {
      collected.push(cleaned);
    }
  }

  const joined = collected.join(' ').trim();
  return {
    text: joined.slice(0, 8000),
    pageCount,
  };
}

/**
 * Extracts readable clinical text from DOCX XML fragments when uncompressed or plain XML is present.
 */
export function extractTextFromDocxBytes(bytes: Uint8Array): string {
  let raw = '';
  try {
    raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
  const xmlTextParts: string[] = [];
  const wtRegex = /<w:t[^>]*>([^<]+)<\/w:t>/g;
  let match: RegExpExecArray | null;
  while ((match = wtRegex.exec(raw)) !== null && xmlTextParts.length < 500) {
    const piece = match[1].trim();
    if (piece) xmlTextParts.push(piece);
  }
  if (xmlTextParts.length > 0) {
    return xmlTextParts.join(' ').replace(/\s+/g, ' ').slice(0, 8000);
  }
  return '';
}

/**
 * Detects key clinical biomarkers, vitals, and abnormal flags from extracted text.
 */
export function extractClinicalSignals(text: string): AbnormalClinicalSignal[] {
  if (!text) return [];
  const signals: AbnormalClinicalSignal[] = [];

  const rules: Array<{
    marker: string;
    regex: RegExp;
    evaluate: (num: number, secondary?: number) => { severity: AbnormalClinicalSignal['severity']; context: string } | null;
    format: (m: RegExpMatchArray) => string;
  }> = [
    {
      marker: 'HbA1c',
      regex: /hba1c\s*[:=-]?\s*(\d{1,2}(?:\.\d+)?)\s*%?/i,
      format: (m) => `${m[1]}%`,
      evaluate: (v) =>
        v >= 6.5
          ? { severity: 'high', context: 'Meets diabetic range (>= 6.5%); correlate with fasting glucose and medication adherence.' }
          : v >= 5.7
          ? { severity: 'attention', context: 'Prediabetic range (5.7% - 6.4%); lifestyle and repeat monitoring advised.' }
          : null,
    },
    {
      marker: 'Fasting Blood Glucose',
      regex: /(?:fasting\s*(?:blood\s*)?(?:glucose|sugar)|fbs)\s*[:=-]?\s*(\d{2,3}(?:\.\d+)?)\s*(?:mg\/dl)?/i,
      format: (m) => `${m[1]} mg/dL`,
      evaluate: (v) =>
        v >= 126
          ? { severity: 'high', context: 'Elevated fasting glucose (>= 126 mg/dL).' }
          : v < 70
          ? { severity: 'critical', context: 'Hypoglycemic reading (< 70 mg/dL); immediate review required.' }
          : null,
    },
    {
      marker: 'Blood Pressure',
      regex: /(?:bp|blood\s*pressure)\s*[:=-]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/i,
      format: (m) => `${m[1]}/${m[2]} mmHg`,
      evaluate: (sys, dia = 0) =>
        sys >= 180 || dia >= 120
          ? { severity: 'critical', context: 'Hypertensive crisis threshold (>= 180/120 mmHg).' }
          : sys >= 140 || dia >= 90
          ? { severity: 'high', context: 'Stage 2 hypertension range (>= 140/90 mmHg).' }
          : sys < 90 || dia < 60
          ? { severity: 'low', context: 'Hypotensive range (< 90/60 mmHg).' }
          : null,
    },
    {
      marker: 'SpO2',
      regex: /spo2\s*[:=-]?\s*(\d{2,3})\s*%?/i,
      format: (m) => `${m[1]}%`,
      evaluate: (v) =>
        v < 92
          ? { severity: 'critical', context: 'Hypoxemia (< 92% SpO2); assess respiratory status urgently.' }
          : v < 95
          ? { severity: 'attention', context: 'Borderline oxygen saturation (92% - 94%).' }
          : null,
    },
    {
      marker: 'Hemoglobin',
      regex: /(?:hemoglobin|hb)\s*[:=-]?\s*(\d{1,2}(?:\.\d+)?)\s*(?:g\/dl)?/i,
      format: (m) => `${m[1]} g/dL`,
      evaluate: (v) =>
        v < 8
          ? { severity: 'critical', context: 'Severe anemia (< 8.0 g/dL).' }
          : v < 12
          ? { severity: 'low', context: 'Reduced hemoglobin (< 12.0 g/dL); evaluate anemia workup.' }
          : null,
    },
    {
      marker: 'LDL Cholesterol',
      regex: /ldl(?:\s*cholesterol)?\s*[:=-]?\s*(\d{2,3}(?:\.\d+)?)\s*(?:mg\/dl)?/i,
      format: (m) => `${m[1]} mg/dL`,
      evaluate: (v) =>
        v >= 160
          ? { severity: 'high', context: 'High LDL cholesterol (>= 160 mg/dL); review cardiovascular risk profile.' }
          : v >= 130
          ? { severity: 'attention', context: 'Borderline high LDL cholesterol (130 - 159 mg/dL).' }
          : null,
    },
    {
      marker: 'Serum Creatinine',
      regex: /creatinine\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:mg\/dl)?/i,
      format: (m) => `${m[1]} mg/dL`,
      evaluate: (v) =>
        v > 1.3
          ? { severity: 'high', context: 'Elevated serum creatinine (> 1.3 mg/dL); verify eGFR and hydration/renal meds.' }
          : null,
    },
    {
      marker: 'eGFR',
      regex: /egfr\s*[:=-]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:ml\/min(?:\/1\.73\s*m[2²])?)?/i,
      format: (m) => `${m[1]} mL/min/1.73m²`,
      evaluate: (v) =>
        v < 30
          ? { severity: 'critical', context: 'Severely reduced eGFR (< 30 mL/min/1.73m²); metformin contraindicated and urgent nephrology review.' }
          : v < 60
          ? { severity: 'high', context: 'Reduced eGFR (30–59 mL/min/1.73m²); renally dose-adjust medications and monitor BMP.' }
          : null,
    },
    {
      marker: 'Troponin',
      regex: /(?:hs-?)?troponin(?:\s*[it])?\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(ng\/ml|ng\/l)?/i,
      format: (m) => `${m[1]} ${m[2] || 'ng/mL'}`,
      evaluate: (v, _sec) =>
        v >= 0.04
          ? { severity: 'critical', context: 'Elevated cardiac troponin threshold; rule out acute myocardial injury immediately.' }
          : null,
    },
    {
      marker: 'Heart Rate',
      regex: /(?:hr|heart\s*rate|pulse)\s*[:=-]?\s*(\d{2,3})\s*(?:bpm)?/i,
      format: (m) => `${m[1]} bpm`,
      evaluate: (v) =>
        v >= 130
          ? { severity: 'critical', context: 'Marked tachycardia (>= 130 bpm); evaluate hemodynamic stability immediately.' }
          : v > 100
          ? { severity: 'high', context: 'Tachycardia (> 100 bpm); correlate with fever, pain, volume status, or cardiopulmonary cause.' }
          : v < 50
          ? { severity: 'low', context: 'Bradycardia (< 50 bpm); review beta-blockers/AV conduction and symptoms.' }
          : null,
    },
    {
      marker: 'Temperature',
      regex: /(?:temp(?:erature)?|fever)\s*[:=-]?\s*(\d{2,3}(?:\.\d+)?)\s*°?\s*([fc])/i,
      format: (m) => `${m[1]}°${m[2].toUpperCase()}`,
      evaluate: (v) =>
        v >= 103
          ? { severity: 'critical', context: 'High-grade fever (>= 103°F / 39.4°C); urgent sepsis/infection evaluation.' }
          : v >= 100.4
          ? { severity: 'high', context: 'Febrile reading (>= 100.4°F / 38.0°C); assess source and vitals.' }
          : null,
    },
  ];

  for (const rule of rules) {
    const match = text.match(rule.regex);
    if (!match) continue;
    // Normalize units before threshold evaluation (Troponin ng/L -> ng/mL, Temperature °C -> °F)
    let primary = Number(match[1]);
    if (rule.marker === 'Troponin' && (match[2] || '').toLowerCase() === 'ng/l') {
      primary = primary / 1000;
    } else if (rule.marker === 'Temperature' && (match[2] || '').toLowerCase() === 'c') {
      primary = (primary * 9) / 5 + 32;
    }
    const secondary = match[2] ? Number(match[2]) : undefined;
    if (!Number.isFinite(primary)) continue;
    const evalRes = rule.evaluate(primary, secondary);
    if (evalRes) {
      signals.push({
        marker: rule.marker,
        value: rule.format(match),
        severity: evalRes.severity,
        context: evalRes.context,
      });
    }
  }

  return signals;
}

async function readFileAsDataUrlSafe(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }
  const buf = await file.arrayBuffer();
  const b64 = Buffer.from(buf).toString('base64');
  return `data:${file.type || 'application/octet-stream'};base64,${b64}`;
}

async function inspectImageDimensions(dataUrl: string): Promise<{ width?: number; height?: number }> {
  if (typeof Image === 'undefined' || !dataUrl.startsWith('data:image/')) return {};
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({});
    img.src = dataUrl;
  });
}

async function inspectVideoDuration(file: File): Promise<{ durationSec?: number; width?: number; height?: number }> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return {};
  }
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    const objUrl = URL.createObjectURL(file);
    const cleanup = () => {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {
        // ignore
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve({});
    }, 1500);
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      const res = {
        durationSec: Number.isFinite(video.duration) ? Math.round(video.duration) : undefined,
        width: video.videoWidth || undefined,
        height: video.videoHeight || undefined,
      };
      cleanup();
      resolve(res);
    };
    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve({});
    };
    video.src = objUrl;
  });
}

/**
 * Validates, extracts content/metadata, encrypts with AES-256-GCM, and tracks progress.
 */
export async function processClinicalFileUpload(
  file: File,
  actorEmail: string,
  onProgress?: (update: ClinicalUploadProgress) => void
): Promise<DoctorAssistantFile> {
  const report = (
    progress: number,
    stage: ClinicalUploadProgress['stage'],
    error?: string
  ) => {
    onProgress?.({ fileName: file.name, progress, stage, error });
  };

  report(15, 'validating');
  const validation = await validateUploadedFile(file, {
    maxSizeMb: 10,
    maxVideoSizeMb: 50,
    allowPdf: true,
    allowVideo: true,
    allowDocuments: true,
  });

  if (!validation.valid || !validation.category) {
    const errMsg = validation.error || `Unsupported file "${file.name}".`;
    report(100, 'error', errMsg);
    throw new Error(errMsg);
  }

  report(45, 'extracting');
  const category = validation.category;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let extractedText = '';
  let transcript: string | undefined;
  let mediaMetadata: DoctorAssistantFile['mediaMetadata'] = {};

  if (category === 'document') {
    if (validation.detectedType === 'docx') {
      extractedText = extractTextFromDocxBytes(bytes);
    } else {
      try {
        extractedText = await file.text();
      } catch {
        extractedText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      }
    }
    extractedText = extractedText.slice(0, 8000);
  } else if (category === 'pdf') {
    const pdfRes = extractTextFromPdfBytes(bytes);
    extractedText = pdfRes.text;
    mediaMetadata = { pageCount: pdfRes.pageCount };
  } else if (category === 'image') {
    const dataUrl = await readFileAsDataUrlSafe(file);
    mediaMetadata = await inspectImageDimensions(dataUrl);
    extractedText = `Clinical Image (${validation.detectedType?.toUpperCase() || 'IMAGE'})${
      mediaMetadata.width ? `, ${mediaMetadata.width}x${mediaMetadata.height}px` : ''
    }: ${file.name}`;
  } else if (category === 'video') {
    mediaMetadata = await inspectVideoDuration(file);
    const durationLabel = mediaMetadata.durationSec ? `${mediaMetadata.durationSec}s` : 'duration pending';
    transcript = `Video examination uploaded (${file.name}, ${durationLabel}). Add spoken or visual clinical notes if audio transcription is not attached.`;
    extractedText = transcript;
  }

  report(80, 'encrypting');
  // Avoid storing giant 50MB video base64 in localStorage; keep dataUrl for files <= 4MB
  const dataUrl = file.size <= 4 * 1024 * 1024 ? await readFileAsDataUrlSafe(file) : '';
  const sensitiveBundle = JSON.stringify({
    dataUrl,
    extractedText,
    transcript,
  });
  const encryptedPayload = await encryptSensitivePayload(sensitiveBundle, actorEmail);

  const sizeKb = Math.max(1, Math.round(file.size / 1024));
  const textPreview =
    extractedText.trim() ||
    `${file.name} (${sizeKb} KB, ${category.toUpperCase()})`;

  report(100, 'complete');
  return {
    id: `llm-file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: sanitizePlainText(file.name, 160) || 'clinical-file',
    mimeType: file.type || 'application/octet-stream',
    category,
    detectedType: validation.detectedType,
    sizeBytes: file.size,
    uploadedAt: new Date().toISOString(),
    uploadedByEmail: actorEmail,
    extractedText,
    transcript,
    textPreview: textPreview.slice(0, 1200),
    mediaMetadata,
    encryptedPayload,
    isEncrypted: true,
    thumbnailUrl: category === 'image' && dataUrl.startsWith('data:image/') ? dataUrl : undefined,
  };
}

export async function decryptClinicalFileDataUrl(
  file: DoctorAssistantFile,
  actorEmail: string
): Promise<string> {
  if (file.thumbnailUrl) return file.thumbnailUrl;
  try {
    const raw = await decryptSensitivePayload(file.encryptedPayload, actorEmail);
    const parsed = JSON.parse(raw);
    return typeof parsed?.dataUrl === 'string' ? parsed.dataUrl : '';
  } catch {
    return '';
  }
}

/**
 * Normalises a clinician query into clean, professional prose for user-facing summaries.
 * Strips the internal composer routing prefix (e.g. "[Mode: … | Persona: … | Routing: …]")
 * and any stray wrapping quotes so internal tokens never leak into clinical output.
 */
function toClinicalQuerySubject(prompt: string): string {
  const withoutPrefix = prompt.replace(/^\s*\[[^\]]*\]\s*/, '');
  const unquoted = withoutPrefix.replace(/^[\s"'`]+|[\s"'`]+$/g, '').trim();
  return unquoted || 'the uploaded clinical record';
}

/**
 * Correlates extracted clinical text, media metadata, and biomarkers across all files,
 * identifies gaps/ambiguities, and generates targeted follow-up questions with suggestions.
 */
export function correlateMedicalFiles(
  files: DoctorAssistantFile[],
  userPrompt: string
): Omit<
  DeepResearchAnalysis,
  | 'generatedBy'
  | 'latencyMs'
  | 'clinicalInsights'
  | 'differentialDiagnoses'
  | 'treatmentRecommendations'
  | 'citations'
  | 'validationChecks'
> {
  const combinedText = [
    userPrompt,
    ...files.map((f) => `${f.name}\n${f.extractedText}\n${f.transcript || ''}`),
  ].join('\n\n');

  const abnormalSignals = extractClinicalSignals(combinedText);

  const fileInsights = files.map((file) => {
    const fileSignals = extractClinicalSignals(`${file.extractedText}\n${file.transcript || ''}`);
    const findings: string[] = [];

    if (file.category === 'pdf') {
      findings.push(
        `Parsed PDF (${file.mediaMetadata?.pageCount || 1} page${(file.mediaMetadata?.pageCount || 1) > 1 ? 's' : ''}): ${
          file.extractedText ? file.extractedText.slice(0, 180) : 'Scanned/image-based PDF detected.'
        }`
      );
    } else if (file.category === 'image') {
      findings.push(
        `Clinical image ready for visual review (${file.mediaMetadata?.width ? `${file.mediaMetadata.width}x${file.mediaMetadata.height}px` : file.mimeType}).`
      );
    } else if (file.category === 'video') {
      findings.push(
        `Clinical video artifact (${file.mediaMetadata?.durationSec ? `${file.mediaMetadata.durationSec}s` : 'video stream'}) — ${
          file.transcript || 'Transcript review queued.'
        }`
      );
    } else {
      findings.push(`Document parsed (${file.name}): ${file.extractedText.slice(0, 180)}`);
    }

    for (const sig of fileSignals) {
      findings.push(`Flagged ${sig.marker}: ${sig.value} (${sig.severity.toUpperCase()})`);
    }

    return {
      fileName: file.name,
      category: file.category,
      keyFindings: findings,
    };
  });

  const crossFileCorrelations: string[] = [];
  const categoriesPresent = new Set(files.map((f) => f.category));

  if (files.length >= 2) {
    crossFileCorrelations.push(
      `Correlated ${files.length} clinical artifacts across ${Array.from(categoriesPresent).join(', ')} modalities.`
    );
  }
  const hasMetabolic = abnormalSignals.some((s) => s.marker === 'HbA1c' || s.marker === 'Fasting Blood Glucose');
  const hasVascular = abnormalSignals.some((s) => s.marker === 'Blood Pressure' || s.marker === 'LDL Cholesterol');
  if (hasMetabolic && hasVascular) {
    crossFileCorrelations.push(
      'Cardiometabolic cluster detected: concurrent glycemic and blood-pressure/lipid elevations warrant unified risk stratification (ASCVD + renal screening).'
    );
  } else if (abnormalSignals.length > 0) {
    crossFileCorrelations.push(
      `Identified ${abnormalSignals.length} out-of-range clinical parameter${abnormalSignals.length > 1 ? 's' : ''} requiring correlation with active medications and baseline trends.`
    );
  }
  if (categoriesPresent.has('image') && (categoriesPresent.has('pdf') || categoriesPresent.has('document'))) {
    crossFileCorrelations.push(
      'Cross-referenced visual imaging artifact against structured laboratory/clinical document text.'
    );
  }
  if (categoriesPresent.has('video') && files.length > 1) {
    crossFileCorrelations.push(
      'Paired video clinical observation/transcript with uploaded written diagnostic records.'
    );
  }

  // Detect gaps and ambiguities
  const dataGaps: string[] = [];
  if (!/\b\d{1,3}\s*(?:yo|y\/o|years?\s*old|yrs|[MF])\b/i.test(combinedText)) {
    dataGaps.push('Patient age and biological sex are not explicitly stated in the prompt or uploaded files.');
  }
  if (!/(?:allergy|allergies|nkda|no known drug)/i.test(combinedText)) {
    dataGaps.push('Medication allergy status (e.g., NKDA vs. beta-lactam/sulfa sensitivity) is missing.');
  }
  if (!/(?:onset|duration|days|weeks|months|since)/i.test(combinedText)) {
    dataGaps.push('Symptom onset timeline or duration since last baseline lab/visit is unclear.');
  }
  if (files.some((f) => f.category === 'video' && (!f.transcript || f.transcript.startsWith('Video examination uploaded')))) {
    dataGaps.push('Uploaded video lacks a clinician-verified spoken/observation transcript.');
  }
  if (files.some((f) => f.category === 'pdf' && f.extractedText.length < 25)) {
    dataGaps.push('One or more PDFs appear scan-based with minimal embedded text; confirm key numeric values visually.');
  }

  const followUpQuestions: FollowUpQuestion[] = [];
  if (abnormalSignals.length > 0) {
    const markers = abnormalSignals.map((s) => s.marker).join(', ');
    followUpQuestions.push({
      id: 'fq-meds-baseline',
      question: `Are the flagged values (${markers}) new findings compared to the patient's prior baseline, and what medications is the patient currently taking?`,
      rationale: 'Distinguishes acute decompensation from chronic baseline and prevents duplicate/interacting therapy.',
      suggestions: [
        'New elevation compared to 6 months ago; currently on Metformin 500mg BD',
        'Known chronic trend; patient reports missed doses over the past 2 weeks',
        'Baseline unavailable — treat as initial diagnostic workup',
      ],
    });
  }

  if (dataGaps.some((g) => g.includes('onset timeline'))) {
    followUpQuestions.push({
      id: 'fq-symptom-timeline',
      question: 'When did the primary symptoms start, and have they been progressive, episodic, or stable?',
      rationale: 'Acuity and progression speed directly guide urgency and differential ranking.',
      suggestions: [
        'Acute onset within the past 24–48 hours with worsening severity',
        'Gradual progression over 2–4 weeks',
        'Asymptomatic / incidental finding on routine screening',
      ],
    });
  }

  if (categoriesPresent.has('image') || categoriesPresent.has('video')) {
    followUpQuestions.push({
      id: 'fq-media-context',
      question: 'What specific anatomical region, clinical exam maneuver, or visual finding should be prioritized in the uploaded media?',
      rationale: 'Focuses multimodal correlation on the exact clinical region of interest.',
      suggestions: [
        'Evaluate respiratory effort / gait observation in the video',
        'Correlate skin/lesion or radiographic image with localized tenderness',
        'Confirm prescription handwriting / dosage legibility in the photo',
      ],
    });
  }

  if (followUpQuestions.length === 0) {
    followUpQuestions.push({
      id: 'fq-clinical-goal',
      question: 'Would you like the synthesis focused on differential diagnosis, medication safety/interactions, or patient counseling points?',
      rationale: 'Tailors the clinical summary to your immediate consultation workflow.',
      suggestions: [
        'Generate prioritized differential diagnosis & workup plan',
        'Check medication interactions and renal/hepatic dosing',
        'Draft clear patient-friendly follow-up instructions',
      ],
    });
  }

  const isSystemicMalaise = /\b(sick|malaise|myalgia|body\s*aches?|bodypains|fatigue|fever|chills|flu|viral)\b/i.test(combinedText);

  const researchSynthesis: string[] = [];
  if (abnormalSignals.length > 0) {
    researchSynthesis.push(
      `Address ${abnormalSignals.map((s) => `${s.marker} (${s.value})`).join(', ')} against symptom trajectory.`
    );
  } else if (isSystemicMalaise) {
    researchSynthesis.push('Assess systemic malaise/myalgia for viral syndrome, bacterial infection, or dehydration.');
    researchSynthesis.push('Record vitals; consider CBC, CRP/ESR, and BMP only if fever or red flags persist.');
  } else {
    researchSynthesis.push('Correlate uploaded records with presentation and examination findings.');
  }
  if (abnormalSignals.length > 0) {
    researchSynthesis.push('Repeat confirmatory testing before acting on single-point abnormalities.');
  }
  researchSynthesis.push('Reconcile allergies/medications and schedule targeted follow-up.');

  const querySubject = toClinicalQuerySubject(userPrompt)
    .replace(/\bbodypains\b/gi, 'body aches (myalgia)')
    .replace(/\bbody\s+pains\b/gi, 'body aches (myalgia)')
    .slice(0, 120);

  const executiveSummary =
    files.length > 0
      ? `${files.length} clinical ${files.length > 1 ? 'files' : 'file'} reviewed for "${querySubject}".${
          abnormalSignals.length > 0
            ? ` Flagged: ${abnormalSignals.map((s) => `${s.marker} ${s.value}`).join(', ')}.`
            : ' No critical numeric thresholds flagged.'
        }`
      : isSystemicMalaise
      ? `Assessment for "${querySubject}": non-specific systemic syndrome (viral prodrome, inflammatory response, or post-exertional myalgia). Check vitals and red flags; attach labs or imaging to correlate.`
      : `Synthesis prepared for "${querySubject}". Attach labs, images, or documents to correlate findings.`;

  return {
    executiveSummary: condenseText(executiveSummary, RESPONSE_LIMITS.summaryChars),
    fileInsights: fileInsights.map((fi) => ({
      ...fi,
      keyFindings: condenseList(fi.keyFindings, RESPONSE_LIMITS.assetCount, 150),
    })),
    crossFileCorrelations: condenseList(
      crossFileCorrelations,
      RESPONSE_LIMITS.correlationCount,
      RESPONSE_LIMITS.bulletChars
    ),
    abnormalSignals,
    researchSynthesis: condenseList(researchSynthesis, 3, RESPONSE_LIMITS.bulletChars),
    dataGaps: condenseList(dataGaps, RESPONSE_LIMITS.gapCount, 170),
    followUpQuestions: followUpQuestions.slice(0, RESPONSE_LIMITS.followUpCount).map((fq) => ({
      ...fq,
      question: condenseText(fq.question, 180),
      rationale: condenseText(fq.rationale, 130),
      suggestions: condenseList(fq.suggestions, 3, 90),
    })),
    disclaimer: CLINICAL_DISCLAIMER,
  };
}

/**
 * Removes unnecessary conversational filler from LLM clinical outputs so
 * physicians receive direct, actionable decision support immediately.
 */
export function stripConversationalFiller(raw: string): string {
  return String(raw || '')
    .replace(/^(?:sure|certainly|of course|absolutely|happy to help|great question|hello|hi there|dear doctor)[!,.\s-]+/i, '')
    .replace(/\b(?:i hope this helps|let me know if you need anything else|please feel free to ask|thank you for sharing)[!. ]*$/i, '')
    .trim();
}

export type DoctorPromptIntent =
  | 'greeting'
  | 'thanks'
  | 'farewell'
  | 'acknowledgement'
  | 'small_talk'
  | 'capabilities'
  | 'clinical';

const CLINICAL_SIGNAL_HINT_RE =
  /\b(pain|ache|fever|cough|dyspnea|shortness|bp|hr|spo2|hba1c|glucose|diabetes|ckd|egfr|creatinine|lipid|troponin|ecg|ekg|ct|mri|xray|x-ray|ultrasound|lab|blood|urine|dose|dosing|mg|mcg|ml|tablet|capsule|rx|prescription|drug|medication|med|antibiotic|interaction|allergy|diagnosis|differential|symptom|patient|male|female|\d{1,3}\s*[mf]\b|rash|headache|migraine|nausea|vomiting|diarrhea|dizziness|syncope|asthma|copd|hypertension|hypotension|sepsis|infection|fracture|swelling|bleeding|pregnant|pregnancy|pediatric|child|infant|elderly)\b/i;

/**
 * Classifies doctor prompt intent before running RAG, biomarker correlation,
 * or clinical synthesis so greetings and brief conversational messages receive
 * simple, natural replies instead of irrelevant medical templates.
 */
export function classifyDoctorPromptIntent(
  prompt: string,
  fileCount = 0
): DoctorPromptIntent {
  if (fileCount > 0) return 'clinical';
  const cleaned = String(prompt || '')
    .trim()
    .toLowerCase()
    .replace(/[!.,?]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned) return 'clinical';
  if (CLINICAL_SIGNAL_HINT_RE.test(cleaned)) return 'clinical';

  if (
    /^(?:hi+|hello+|hey+|heya|howdy|namaste|yo|good\s+(?:morning|afternoon|evening|day)|greetings)(?:\s+(?:there|doc(?:tor)?|olmera|ai|assistant|team))?$/i.test(
      cleaned
    )
  ) {
    return 'greeting';
  }
  if (/^(?:thanks?(?:\s+you)?|thx|ty|appreciate\s+it|many\s+thanks)(?:\s+(?:so\s+much|a\s+lot|doc(?:tor)?|olmera))?$/i.test(cleaned)) {
    return 'thanks';
  }
  if (/^(?:bye+|goodbye|see\s+(?:you|ya)(?:\s+later)?|take\s+care|have\s+a\s+good\s+(?:day|one|night))$/i.test(cleaned)) {
    return 'farewell';
  }
  if (/^(?:ok(?:ay)?|got\s+it|understood|noted|sounds\s+good|great|cool|nice|alright|sure|yes|no|yep|nope)$/i.test(cleaned)) {
    return 'acknowledgement';
  }
  if (/^(?:how\s+are\s+you|how'?s\s+it\s+going|what'?s\s+up|you\s+there|are\s+you\s+online)$/i.test(cleaned)) {
    return 'small_talk';
  }
  if (/^(?:help|who\s+are\s+you|what\s+(?:can|do)\s+you\s+do|how\s+do\s+i\s+use\s+(?:this|you)|what\s+do\s+you\s+support)$/i.test(cleaned)) {
    return 'capabilities';
  }
  return 'clinical';
}

function conversationalReplyFor(intent: Exclude<DoctorPromptIntent, 'clinical'>): string {
  switch (intent) {
    case 'greeting':
      return 'Hello! How can I help with a patient case, medication check, or clinical document today?';
    case 'thanks':
      return "You're welcome. Share the next clinical question or file whenever you're ready.";
    case 'farewell':
      return 'Take care. Reach out anytime you need clinical decision support.';
    case 'acknowledgement':
      return "Understood. Let me know what you'd like to review next.";
    case 'small_talk':
      return 'Ready to help. Share a clinical question, lab result, medication query, or attached file.';
    case 'capabilities':
      return 'I can answer focused clinical questions, check drug interactions and dosing, interpret attached lab PDFs or images, and build structured differentials. Ask a question directly or attach a file.';
  }
}

function buildStructuredClinicalPlan(
  prompt: string,
  abnormalSignals: AbnormalClinicalSignal[],
  ragCitations: ClinicalReference[],
  fileCount = 0
): {
  clinicalInsights: string[];
  differentialDiagnoses: DifferentialDiagnosis[];
  treatmentRecommendations: string[];
  citations: ClinicalReference[];
} {
  const lower = `${prompt} ${abnormalSignals.map((s) => `${s.marker} ${s.value}`).join(' ')}`.toLowerCase();
  const clinicalInsights: string[] = [];
  const differentialDiagnoses: DifferentialDiagnosis[] = [];
  const treatmentRecommendations: string[] = [];

  if (/\b(chest pain|angina|acs|troponin|myocardial|cardiac|dyspnea|shortness of breath)\b/i.test(lower)) {
    clinicalInsights.push('Acute cardiopulmonary symptoms warrant immediate rule-out of life-threatening ACS/PE.');
    differentialDiagnoses.push(
      { condition: 'Acute Coronary Syndrome (ACS)', likelihood: 'High', rationale: 'Chest pain/dyspnea or elevated cardiac risk profile.' },
      { condition: 'Pulmonary Embolism (PE)', likelihood: 'Moderate', rationale: 'Acute dyspnea/tachycardia requires D-dimer or Wells scoring.' },
      { condition: 'Aortic Dissection / Pericarditis', likelihood: 'Low', rationale: 'Consider if tearing pain, asymmetric BP, or pleuritic features.' }
    );
    treatmentRecommendations.push(
      'Obtain 12-lead ECG within 10 minutes, serial high-sensitivity troponin, and continuous pulse oximetry.',
      'Administer oxygen only if SpO2 < 94%; verify antiplatelet contraindications before aspirin dosing.',
      'Escalate immediately to Emergency Medicine / Cardiology if ischemic ECG changes or hemodynamic instability appear.'
    );
  } else if (/\b(hba1c|glucose|diabetes|insulin|metformin|creatinine|egfr|renal|ckd)\b/i.test(lower)) {
    clinicalInsights.push('Glycemic and renal markers require coordinated cardiometabolic and nephroprotective review.');
    differentialDiagnoses.push(
      { condition: 'Suboptimal Type 2 Diabetes Control', likelihood: 'High', rationale: 'Elevated HbA1c/glucose signal or chronic glycemic query.' },
      { condition: 'Chronic Kidney Disease (CKD) Progression', likelihood: 'Moderate', rationale: 'Serum creatinine/eGFR trend warrants staging and urine ACR.' },
      { condition: 'Medication-Related Nephrotoxicity / Dehydration', likelihood: 'Low', rationale: 'Evaluate NSAIDs, ACEi/ARB shifts, and volume status.' }
    );
    treatmentRecommendations.push(
      'Verify eGFR before adjusting or continuing metformin (< 30 mL/min/1.73m² contraindicated).',
      'Order urine albumin-to-creatinine ratio (uACR), fasting lipid panel, and repeat BMP within 2–4 weeks.',
      'Evaluate SGLT2 inhibitor or GLP-1 RA eligibility per current ADA/KDIGO guidelines.'
    );
  } else if (/\b(fever|cough|sore throat|viral|bacterial|pneumonia|infection|myalgia|body\s*aches?|flu)\b/i.test(lower)) {
    clinicalInsights.push('Infectious/inflammatory presentation requires vitals stratification and allergy-safe empiric planning.');
    differentialDiagnoses.push(
      { condition: 'Acute Viral Respiratory / Systemic Syndrome', likelihood: 'High', rationale: 'Constitutional malaise, cough, or fever without focal consolidation.' },
      { condition: 'Community-Acquired Bacterial Infection', likelihood: 'Moderate', rationale: 'Consider if focal exam findings, persistent high fever, or leukocytosis.' },
      { condition: 'Inflammatory / Post-Viral Myalgia', likelihood: 'Low', rationale: 'Consider when symptoms persist beyond expected viral recovery.' }
    );
    treatmentRecommendations.push(
      'Document complete vitals (Temp, HR, RR, BP, SpO2) and check medication/drug allergies before prescribing.',
      'Order CBC with differential, CRP, or chest imaging only if red flags, hypoxia, or prolonged fever persist.',
      'Reserve antibiotics for clear bacterial indicators; use non-beta-lactam alternatives in penicillin-allergic patients.'
    );
  } else if (/\b(hypotension|bradycardia|dizziness|syncope|orthostatic|beta-?blocker|ace\s*inhibitor|polypharmacy)\b/i.test(lower)) {
    clinicalInsights.push('Symptomatic hypotension or bradycardia on vasoactive/rate-controlling therapy requires urgent medication reconciliation.');
    differentialDiagnoses.push(
      { condition: 'Medication-Induced Hypotension / Bradycardia', likelihood: 'High', rationale: 'Beta-blocker and ACE inhibitor exposure with dizziness or low BP/HR.' },
      { condition: 'Volume Depletion / Orthostatic Syndrome', likelihood: 'Moderate', rationale: 'Assess hydration, renal perfusion, and postural vitals.' },
      { condition: 'Cardiac Conduction / Arrhythmic Cause', likelihood: 'Moderate', rationale: 'Obtain 12-lead ECG to rule out high-grade AV block or sinus node dysfunction.' }
    );
    treatmentRecommendations.push(
      'Hold offending antihypertensive or rate-limiting medications pending reassessment of vitals and ECG.',
      'Check orthostatic vitals, 12-lead ECG, BMP (potassium/creatinine), and volume status immediately.',
      'Reconcile all active prescriptions for additive hypotensive or bradycardic interactions before restarting therapy.'
    );
  } else if (abnormalSignals.length > 0 || fileCount > 0) {
    if (abnormalSignals.length > 0) {
      clinicalInsights.push(
        `Abnormal markers flagged: ${abnormalSignals.map((s) => `${s.marker} (${s.value})`).join(', ')}.`
      );
      treatmentRecommendations.push(
        'Confirm abnormal findings with repeat or targeted diagnostic testing before changing therapy.'
      );
    }
    if (fileCount > 0) {
      treatmentRecommendations.push(
        'Correlate extracted file findings with current examination, medications, and follow-up timeline.'
      );
    }
  }

  if (abnormalSignals.length > 0 && !clinicalInsights.some((c) => c.startsWith('Abnormal markers flagged:'))) {
    clinicalInsights.unshift(
      `Flagged ${abnormalSignals.length} abnormal parameter${abnormalSignals.length > 1 ? 's' : ''}: ${abnormalSignals.map((s) => `${s.marker}=${s.value} (${s.severity})`).join('; ')}.`
    );
  }

  const citations: ClinicalReference[] =
    ragCitations.length > 0
      ? ragCitations
      : differentialDiagnoses.length > 0
      ? [
          {
            title: 'Olmera Clinical Decision Support Protocol',
            source: 'Curated Medical RAG Knowledge Base',
            relevance: 'General diagnostic, triage, and medication-safety alignment.',
          },
        ]
      : [];

  return {
    clinicalInsights: condenseList(clinicalInsights, RESPONSE_LIMITS.insightCount, RESPONSE_LIMITS.bulletChars),
    differentialDiagnoses: differentialDiagnoses
      .slice(0, RESPONSE_LIMITS.differentialCount)
      .map((dx) => ({ ...dx, rationale: condenseText(dx.rationale, 120) })),
    treatmentRecommendations: condenseList(
      treatmentRecommendations,
      RESPONSE_LIMITS.treatmentCount,
      RESPONSE_LIMITS.bulletChars
    ),
    citations: citations.slice(0, 2).map((c) => ({ ...c, relevance: condenseText(c.relevance, 90) })),
  };
}

export function validateClinicalResponse(params: {
  text: string;
  citations: ClinicalReference[];
  differentialDiagnoses: DifferentialDiagnosis[];
  treatmentRecommendations: string[];
}): ClinicalValidationResult {
  const warnings: string[] = [];
  const noFiller = !/^(?:sure|certainly|of course|absolutely|happy to help|great question|hello|hi there)[!,.\s-]/i.test(
    params.text.trim()
  );
  if (!noFiller) warnings.push('Response opened with conversational filler.');

  const privacyCompliant = !containsUnredactedPii(params.text);
  if (!privacyCompliant) warnings.push('Unredacted PII pattern detected and flagged for scrubbing.');

  const citationsVerified = params.citations.length > 0;
  if (!citationsVerified) warnings.push('No clinical guideline citations attached.');

  const guidelineAligned =
    params.differentialDiagnoses.length > 0 && params.treatmentRecommendations.length > 0;
  if (!guidelineAligned) warnings.push('Missing structured differential diagnoses or treatment recommendations.');

  return {
    guidelineAligned,
    privacyCompliant,
    citationsVerified,
    noFiller,
    warnings,
  };
}

/**
 * Shared system instruction applied to every model in the AI Doctor Assistant
 * fleet. It forces the answer-first, plain-language, low-jargon behaviour the
 * redesigned interface requires and keeps responses concise and specific.
 */
export const DOCTOR_ASSISTANT_SYSTEM_INSTRUCTION =
  'You are Olmera, a concise clinical decision-support assistant for licensed physicians. ' +
  'Respond directly and proportionately to the doctor\'s exact input. ' +
  'For greetings, thanks, or brief conversational messages, reply in one short friendly sentence with zero medical templates or unsolicited clinical advice. ' +
  'For medical questions, answer the exact question in the first sentence using clear, focused clinical language — no filler, no unrelated context, and no assumed patient history. ' +
  'State urgent/life-threatening risks first when applicable. ' +
  'Add brief next steps (at most 3) only when clinically relevant to the question asked. ' +
  'Keep the entire answer under 120 words. ' +
  'Never invent values, dosages, or citations; ask one focused clarifying question only if critical information is missing.';

/**
 * Converts the clinical validation checks into a 0-1 quality score used to
 * weight this model's contribution to the continuous training pipeline.
 * Higher-quality, privacy-safe, guideline-aligned output contributes more.
 */
export function qualityFromValidation(check: ClinicalValidationResult): number {
  const signals = [check.guidelineAligned, check.privacyCompliant, check.citationsVerified, check.noFiller];
  const passed = signals.filter(Boolean).length;
  const base = passed / signals.length;
  const penalty = Math.min(0.3, check.warnings.length * 0.05);
  return Math.max(0, Math.min(1, Number((base - penalty).toFixed(4))));
}

/** Attachment shape accepted by the /api/llm proxy. */
interface ModelAttachment {
  name: string;
  mimeType: string;
  base64Data?: string;
  extractedText?: string;
}

/**
 * Decrypts and packages attached clinical files into the provider attachment
 * shape expected by /api/llm. Only small images/PDFs are inlined as base64 for
 * multimodal models; extracted text is always supplied so text-only models can
 * still reason over uploaded content.
 */
async function buildModelAttachments(
  files: DoctorAssistantFile[],
  actorEmail: string
): Promise<ModelAttachment[]> {
  const attachments: ModelAttachment[] = [];
  for (const file of files.slice(0, 5)) {
    let base64Data: string | undefined;
    const canInline =
      (file.category === 'image' || file.category === 'pdf') && file.sizeBytes <= 4 * 1024 * 1024;
    if (canInline) {
      const dataUrl = await decryptClinicalFileDataUrl(file, actorEmail).catch(() => '');
      const marker = ';base64,';
      const idx = dataUrl.indexOf(marker);
      if (idx >= 0) base64Data = dataUrl.slice(idx + marker.length);
    }
    const extractedText = `${file.extractedText || ''}\n${file.transcript || ''}`.trim().slice(0, 4000);
    attachments.push({
      name: file.name,
      mimeType: file.mimeType,
      base64Data,
      extractedText: extractedText || undefined,
    });
  }
  return attachments;
}

/**
 * Builds the direct, low-jargon user prompt sent to every model in the fleet.
 * It foregrounds the abnormal signals and RAG guideline citations and asks for
 * a short plain-language answer so responses stay on-topic and concise.
 */
function buildModelPrompt(
  params: { prompt: string; researchMode?: string; agentPersona?: string },
  baseline: ReturnType<typeof correlateMedicalFiles>,
  structured: {
    clinicalInsights: string[];
    differentialDiagnoses: DifferentialDiagnosis[];
    treatmentRecommendations: string[];
    citations: ClinicalReference[];
  }
): string {
  const lines: string[] = [];
  lines.push(`Doctor's question: ${toClinicalQuerySubject(params.prompt)}`);
  if (params.agentPersona) lines.push(`Review focus: ${params.agentPersona}.`);
  if (baseline.abnormalSignals.length > 0) {
    lines.push(
      `Abnormal findings: ${baseline.abnormalSignals
        .map((s) => `${s.marker} ${s.value} (${s.severity})`)
        .join('; ')}.`
    );
  }
  if (structured.citations.length > 0) {
    lines.push(`Guidelines to follow: ${structured.citations.map((c) => `${c.title} — ${c.relevance}`).join('; ')}.`);
  }
  if (params.researchMode) lines.push(`Requested mode: ${params.researchMode}.`);
  lines.push('Answer the question directly in plain language. Keep it under 120 words.');
  return lines.join('\n');
}

function createLlmTimeoutSignal(timeoutMs = 15000): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`LLM request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

/**
 * Runs the LLM-powered Deep Research & Clarification pipeline via /api/llm,
 * integrated with Medical RAG citations, LangSmith tracing, strict validation,
 * and deterministic clinical fallback.
 */
export async function runDeepResearchAnalysis(params: {
  prompt: string;
  files: DoctorAssistantFile[];
  actorEmail: string;
  userRole: string;
  researchMode?: string;
  agentPersona?: string;
  modelRouting?: string;
  /** Clinician-selected model configuration (primary + supporting + fallback). */
  modelConfiguration?: ModelConfiguration;
}): Promise<DeepResearchAnalysis> {
  if (params.userRole !== 'doctor' && params.userRole !== 'admin') {
    throw new Error('Unauthorized: AI Doctor Assistant is restricted to verified physicians and administrators.');
  }
  if (!String(params.prompt || '').trim() && (!params.files || params.files.length === 0)) {
    throw new Error('Please enter patient symptoms, clinical notes, or attach at least one clinical file.');
  }

  const startedAt = Date.now();
  const intent = classifyDoctorPromptIntent(params.prompt, params.files?.length || 0);
  if (intent !== 'clinical') {
    const reply = conversationalReplyFor(intent);
    return {
      executiveSummary: reply,
      clinicalInsights: [],
      differentialDiagnoses: [],
      treatmentRecommendations: [],
      citations: [],
      validationChecks: {
        guidelineAligned: true,
        privacyCompliant: true,
        citationsVerified: true,
        noFiller: true,
        warnings: [],
      },
      fileInsights: [],
      crossFileCorrelations: [],
      abnormalSignals: [],
      researchSynthesis: [],
      dataGaps: [],
      followUpQuestions: [],
      disclaimer: '',
      generatedBy: 'conversation',
      modelUsed: 'olmera-intent-router',
      answerModelId: 'olmera-intent-router',
      attemptedModels: ['olmera-intent-router'],
      latencyMs: Date.now() - startedAt,
    };
  }

  const threadId = `doc-assist-${Date.now()}`;
  const lsRun = langsmithService.startRun({
    name: 'doctor_assistant:clinical_query',
    runType: 'chain',
    tags: ['doctor_assistant', params.agentPersona || 'clinical_agent', params.researchMode || 'custom'],
    inputs: {
      prompt: params.prompt,
      fileCount: params.files.length,
      fileCategories: params.files.map((f) => f.category),
    },
    metadata: {
      thread_id: threadId,
      agentPersona: params.agentPersona || 'Clinical Agent',
      researchMode: params.researchMode || 'Custom',
      modelRouting: params.modelRouting || 'Auto',
    },
  });

  const baseline = correlateMedicalFiles(params.files, params.prompt);

  // Pull evidence-based clinical citations from Medical RAG
  let ragCitations: ClinicalReference[] = [];
  try {
    const ragQuery = `${params.prompt} ${baseline.abnormalSignals.map((s) => s.marker).join(' ')}`.trim();
    const ragRes = await medicalRagService.query(ragQuery, { topK: 3 });
    ragCitations = (ragRes.citations || []).map((c: any) => ({
      title: String(c.title || c.sourceTitle || 'Clinical Guideline'),
      source: String(c.source || c.category || 'Medical RAG'),
      relevance: String(c.snippet || c.excerpt || 'Relevant guideline reference').slice(0, 140),
    }));
  } catch (err) {
    console.warn('Medical RAG query failed:', err);
    ragCitations = [];
  }

  const structured = buildStructuredClinicalPlan(
    params.prompt,
    baseline.abnormalSignals,
    ragCitations,
    params.files.length
  );

  // Resolve the clinician-selected configuration into an ordered plan:
  // primary medical LLM -> reliability-ranked supporting models -> offline engine.
  const config = validateModelConfiguration(params.modelConfiguration || DEFAULT_MODEL_CONFIGURATION);
  const learned = getActiveParameters();
  const plan = resolveExecutionPlan(config);

  const primaryStep = plan.find((s) => !s.isFallback && s.modelId === config.primaryModelId);
  const supportingSteps = plan
    .filter((s) => !s.isFallback && s.chatCapable && s.modelId !== config.primaryModelId)
    .sort((a, b) => reliabilityScore(learned, b.modelId) - reliabilityScore(learned, a.modelId));
  const attemptSteps: ExecutionStep[] = [...(primaryStep ? [primaryStep] : []), ...supportingSteps];
  const attemptedModels: string[] = [];

  const emergencyFlag =
    baseline.abnormalSignals.some((s) => s.severity === 'critical') ||
    /\b(chest pain|acs|troponin|myocardial|anaphylaxis|stroke|cardiac arrest|sepsis)\b/i.test(
      params.prompt
    );

  if (attemptSteps.length > 0) {
    const csrfToken = getOrCreateCsrfToken();
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
    const attachments = await buildModelAttachments(params.files, params.actorEmail);
    const structuredPrompt = buildModelPrompt(params, baseline, structured);

    for (const step of attemptSteps) {
      attemptedModels.push(step.modelId);
      const attemptStart = Date.now();
      const timeout = createLlmTimeoutSignal(15000);
      try {
        const res = await fetch('/api/llm', {
          method: 'POST',
          credentials: 'same-origin',
          signal: timeout.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({
            provider: step.proxyProvider === 'gemini' ? 'gemini' : 'nvidia',
            model: step.apiModel || step.modelId,
            prompt: structuredPrompt,
            systemInstruction: DOCTOR_ASSISTANT_SYSTEM_INSTRUCTION,
            temperature: 0.1,
            maxTokens: 800,
            attachments,
          }),
        });

        if (!res.ok) throw new Error(`model ${step.modelId} responded ${res.status}`);
        const data = await res.json();
        const cleanedLlmText = scrubStringForTelemetry(
          stripConversationalFiller(String(data?.text || data?.content || data?.reply || ''))
        );
        if (!cleanedLlmText) throw new Error(`model ${step.modelId} returned empty output`);

        const validationChecks = validateClinicalResponse({
          text: cleanedLlmText,
          citations: structured.citations,
          differentialDiagnoses: structured.differentialDiagnoses,
          treatmentRecommendations: structured.treatmentRecommendations,
        });
        const latencyMs = Date.now() - startedAt;

        // Aggregate de-identified output + performance for continuous training.
        captureTrainingSample({
          query: params.prompt,
          output: cleanedLlmText,
          modelId: step.modelId,
          role: step.role,
          latencyMs: Date.now() - attemptStart,
          success: true,
          qualityScore: qualityFromValidation(validationChecks),
        });

        const auditId = await recordDeepResearchAudit({
          params,
          model: step.apiModel || step.modelId,
          content: cleanedLlmText,
          latencyMs,
          flags: validationChecks.warnings,
          emergencyFlag,
        });
        langsmithService.endRun(lsRun.id, {
          outputs: {
            executiveSummary: cleanedLlmText,
            citations: structured.citations,
            validationChecks,
            generatedBy: 'llm_proxy',
          },
          metadata: { latencyMs, modelUsed: step.modelId, emergencyFlag },
        });
        maybeTriggerTrainingRun();
        return {
          ...baseline,
          ...structured,
          executiveSummary: condenseText(cleanedLlmText, RESPONSE_LIMITS.summaryChars),
          validationChecks,
          generatedBy: 'llm_proxy',
          modelUsed: step.modelId,
          answerModelId: step.modelId,
          attemptedModels: [...attemptedModels],
          auditId,
          traceId: lsRun.traceId,
          latencyMs,
        };
      } catch {
        // Record the failed attempt (de-identified) and fall through to the next model.
        captureTrainingSample({
          query: params.prompt,
          output: '',
          modelId: step.modelId,
          role: step.role,
          latencyMs: Date.now() - attemptStart,
          success: false,
          qualityScore: 0,
          flagged: true,
        });
      } finally {
        timeout.clear();
      }
    }
  }

  const hasStructuredSignals =
    baseline.abnormalSignals.length > 0 ||
    params.files.length > 0 ||
    structured.differentialDiagnoses.length > 0;
  const fallbackText = hasStructuredSignals
    ? baseline.executiveSummary
    : `Live AI reasoning is currently unavailable for "${toClinicalQuerySubject(params.prompt).slice(0, 80)}". Please retry shortly or attach structured lab values/clinical notes for direct review.`;
  const sanitizedSummary = scrubStringForTelemetry(stripConversationalFiller(fallbackText));
  const validationChecks = validateClinicalResponse({
    text: sanitizedSummary,
    citations: structured.citations,
    differentialDiagnoses: structured.differentialDiagnoses,
    treatmentRecommendations: structured.treatmentRecommendations,
  });
  const fallbackLatency = Date.now() - startedAt;
  const fallbackAuditId = await recordDeepResearchAudit({
    params,
    model: 'olmera-clinical-research-engine',
    content: sanitizedSummary,
    latencyMs: fallbackLatency,
    flags: ['medgemma_unavailable', ...validationChecks.warnings],
    emergencyFlag,
  });
  langsmithService.endRun(lsRun.id, {
    outputs: {
      executiveSummary: sanitizedSummary,
      citations: structured.citations,
      validationChecks,
      generatedBy: 'clinical_research_engine',
    },
    metadata: { latencyMs: fallbackLatency, modelUsed: 'olmera-clinical-research-engine', emergencyFlag },
  });

  return {
    ...baseline,
    researchSynthesis: hasStructuredSignals ? baseline.researchSynthesis : [],
    dataGaps: hasStructuredSignals ? baseline.dataGaps : [],
    followUpQuestions: hasStructuredSignals ? baseline.followUpQuestions : [],
    ...structured,
    executiveSummary: condenseText(sanitizedSummary, RESPONSE_LIMITS.summaryChars),
    validationChecks,
    generatedBy: 'clinical_research_engine',
    modelUsed: 'olmera-clinical-research-engine',
    answerModelId: 'olmera-clinical-research-engine',
    attemptedModels: [...attemptedModels, 'olmera-clinical-research-engine'],
    auditId: fallbackAuditId,
    traceId: lsRun.traceId,
    latencyMs: fallbackLatency,
  };
}

/**
 * Writes an AI-generated clinical recommendation to the HIPAA audit trail
 * (de-identified) for the doctor deep-research workflow.
 */
async function recordDeepResearchAudit(params: {
  params: { prompt: string; actorEmail: string; userRole: string };
  model: string;
  content: string;
  latencyMs: number;
  flags: string[];
  emergencyFlag: boolean;
}): Promise<string | undefined> {
  try {
    const [queryHash, recommendationHash] = await Promise.all([
      sha256Digest(params.params.prompt),
      sha256Digest(params.content),
    ]);
    const entry = await logAIRecommendation({
      querySummary: deidentifySummary(params.params.prompt),
      queryHash,
      recommendationHash,
      useCase: 'clinical_research',
      actorEmail: params.params.actorEmail,
      actorRole: params.params.userRole,
      provider: 'nvidia',
      model: params.model,
      latencyMs: params.latencyMs,
      emergencyFlag: params.emergencyFlag,
      disclaimerShown: true,
      safetyFlags: params.flags,
    });
    return entry.id;
  } catch {
    return undefined;
  }
}

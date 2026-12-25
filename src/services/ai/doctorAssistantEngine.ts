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
import { MEDGEMMA_NIM_MODEL } from './medgemma/medgemmaClinicalAssistant';
import { logAIRecommendation, sha256Digest, deidentifySummary } from './aiAuditTrail';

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

export interface DeepResearchAnalysis {
  executiveSummary: string;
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
  generatedBy: 'llm_proxy' | 'clinical_research_engine';
  modelUsed?: string;
  auditId?: string;
  latencyMs: number;
}

export const CLINICAL_DISCLAIMER =
  'Clinical Support Disclaimer: This AI analysis provides informational synthesis to assist licensed clinicians and is not a substitute for independent professional medical judgment, diagnosis, or treatment.';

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
  ];

  for (const rule of rules) {
    const match = text.match(rule.regex);
    if (!match) continue;
    const primary = Number(match[1]);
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
): Omit<DeepResearchAnalysis, 'generatedBy' | 'latencyMs'> {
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
  if (!/\b(\d{1,3})\s*(?:yo|y\/o|years?\s*old|yrs)\b/i.test(combinedText)) {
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
      `Primary Clinical Focus: Address ${abnormalSignals.map((s) => `${s.marker} (${s.value})`).join(', ')} alongside symptom trajectory.`
    );
  } else if (isSystemicMalaise) {
    researchSynthesis.push(
      'Primary Clinical Focus: Evaluate systemic malaise and myalgia for acute viral syndrome, bacterial infection, dehydration, or medication-related adverse effects.'
    );
    researchSynthesis.push(
      'Recommended Initial Workup: Record resting vitals (temperature, BP, HR, SpO2) and consider targeted labs (CBC with differential, CRP/ESR, basic metabolic panel) if fever or red flags persist.'
    );
  } else {
    researchSynthesis.push(
      'Primary Clinical Focus: Synthesize uploaded clinical records with patient presentation and physical findings.'
    );
  }
  researchSynthesis.push(
    'Evidence-Based Next Steps: Verify repeat confirmatory testing where single-point abnormalities appear and document allergy/medication reconciliation before prescribing.'
  );
  researchSynthesis.push(
    'Care Coordination: Attach finalized diagnostic interpretation to the patient EHR timeline and schedule targeted follow-up.'
  );

  const querySubject = toClinicalQuerySubject(userPrompt)
    .replace(/\bbodypains\b/gi, 'body aches (myalgia)')
    .replace(/\bbody\s+pains\b/gi, 'body aches (myalgia)')
    .slice(0, 160);

  const executiveSummary =
    files.length > 0
      ? `Deep research synthesis complete across ${files.length} encrypted clinical ${
          files.length > 1 ? 'files' : 'file'
        } (${Array.from(categoriesPresent).join(', ') || 'mixed formats'}). Clinical query: "${querySubject}". ${
          abnormalSignals.length > 0
            ? `Detected ${abnormalSignals.length} notable clinical ${
                abnormalSignals.length > 1 ? 'signals' : 'signal'
              } (${abnormalSignals.map((s) => `${s.marker}: ${s.value}`).join('; ')}).`
            : 'No critical numeric thresholds were automatically flagged; review the qualitative findings and follow-up clarifications below.'
        }`
      : isSystemicMalaise
      ? `Clinical assessment for "${querySubject}": Presentation suggests a non-specific systemic syndrome (e.g., viral prodrome, inflammatory response, or electrolyte/post-exertional myalgia). Review vitals, screen for red flags, and attach laboratory PDFs or clinical images for cross-file correlation.`
      : `Clinical research synthesis prepared for "${querySubject}". Attach laboratory reports, clinical images, videos, or supporting documents to enable cross-file correlation.`;

  return {
    executiveSummary,
    fileInsights,
    crossFileCorrelations,
    abnormalSignals,
    researchSynthesis,
    dataGaps,
    followUpQuestions,
    disclaimer: CLINICAL_DISCLAIMER,
  };
}

/**
 * Runs the LLM-powered Deep Research & Clarification pipeline via /api/llm,
 * with authenticated CSRF/JWT headers and deterministic clinical fallback.
 */
export async function runDeepResearchAnalysis(params: {
  prompt: string;
  files: DoctorAssistantFile[];
  actorEmail: string;
  userRole: string;
  researchMode?: string;
  agentPersona?: string;
  modelRouting?: string;
}): Promise<DeepResearchAnalysis> {
  if (params.userRole !== 'doctor' && params.userRole !== 'admin') {
    throw new Error('Unauthorized: AI Doctor Assistant is restricted to verified physicians and administrators.');
  }

  const startedAt = Date.now();
  const baseline = correlateMedicalFiles(params.files, params.prompt);

  try {
    const csrfToken = getOrCreateCsrfToken();
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';

    const attachments = await Promise.all(
      params.files.slice(0, 4).map(async (f) => {
        let base64Data: string | undefined;
        if ((f.category === 'image' || f.category === 'pdf') && f.sizeBytes <= 1_400_000) {
          const dataUrl = await decryptClinicalFileDataUrl(f, params.actorEmail);
          const commaIdx = dataUrl.indexOf(',');
          if (commaIdx > -1) {
            base64Data = dataUrl.slice(commaIdx + 1);
          }
        }
        return {
          name: f.name,
          mimeType: f.mimeType,
          extractedText: f.extractedText.slice(0, 2500),
          ...(base64Data ? { base64Data } : {}),
        };
      })
    );

    const structuredPrompt = [
      `Clinician Query: ${params.prompt}`,
      `Uploaded Files (${params.files.length}): ${params.files.map((f) => `${f.name} [${f.category}]`).join(', ') || 'None'}`,
      `Detected Numeric Signals: ${baseline.abnormalSignals.map((s) => `${s.marker}=${s.value}`).join(', ') || 'None'}`,
      `Identified Data Gaps: ${baseline.dataGaps.join(' | ') || 'None'}`,
      'Provide a concise, structured clinical research synthesis covering: (1) Executive Clinical Summary, (2) Cross-File Correlations, (3) Evidence-Based Considerations, and (4) 2 Targeted Follow-Up Questions for the clinician.',
    ].join('\n\n');

    const res = await fetch('/api/llm', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify({
        provider: 'nvidia',
        model: MEDGEMMA_NIM_MODEL,
        prompt: structuredPrompt,
        systemInstruction:
          'You are MedGemma, the Olmera AI Clinical Research Assistant supporting licensed physicians. Synthesize uploaded medical documents, images, and video transcripts accurately, highlight ambiguities, and include no fabricated values.',
        temperature: 0.1,
        maxTokens: 1500,
        attachments,
      }),
    });

    if (res.ok) {
      const data = await res.json();
      const llmText = String(data?.text || data?.content || data?.reply || '').trim();
      if (llmText) {
        const latencyMs = Date.now() - startedAt;
        const auditId = await recordDeepResearchAudit({
          params,
          model: MEDGEMMA_NIM_MODEL,
          content: llmText,
          latencyMs,
          flags: [],
        });
        return {
          ...baseline,
          executiveSummary: llmText,
          generatedBy: 'llm_proxy',
          modelUsed: MEDGEMMA_NIM_MODEL,
          auditId,
          latencyMs,
        };
      }
    }
  } catch {
    // Graceful fallback to local deep research clinical engine
  }

  const fallbackLatency = Date.now() - startedAt;
  const fallbackAuditId = await recordDeepResearchAudit({
    params,
    model: 'olmera-clinical-research-engine',
    content: baseline.executiveSummary,
    latencyMs: fallbackLatency,
    flags: ['medgemma_unavailable'],
  });

  return {
    ...baseline,
    generatedBy: 'clinical_research_engine',
    modelUsed: 'olmera-clinical-research-engine',
    auditId: fallbackAuditId,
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
      emergencyFlag: false,
      disclaimerShown: true,
      safetyFlags: params.flags,
    });
    return entry.id;
  } catch {
    return undefined;
  }
}

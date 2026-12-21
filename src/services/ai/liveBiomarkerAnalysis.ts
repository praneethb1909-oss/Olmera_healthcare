/**
 * Olmera Healthcare - Live AI Biomarkers Analysis Platform Engine
 *
 * Orchestrates end-to-end live analysis when a doctor or patient clicks "AI Biomarkers":
 * 1. Extracts text/entities exclusively from the uploaded health report content (OCR + MedGemma)
 * 2. MCP (Model Context Protocol) standardized tool calls & versioned context persistence
 * 3. Medical RAG retrieval with PHI redaction & guideline validation
 * 4. A2A (Agent-to-Agent) 5-agent clinical care workflow
 * 5. LLM Synthesis at a fixed, non-modifiable temperature of 0.1
 * 6. Fact-checking & hallucination verification against RAG citations
 */

import { SmartLLMRouter } from './routing';
import {
  extractBiomarkers,
  ExtractedReportSummary,
  LabBiomarker,
  normalizeBiomarkerUnit,
  convertBiomarkerUnit,
} from './reportExtractor';
export { normalizeBiomarkerUnit, convertBiomarkerUnit };
import { medicalRagService, MedicalRagResponse, HallucinationCheckResult } from './rag/medicalRagService';
import { a2aFramework } from './a2a/a2aFramework';
import { mcpBridge, MCPHealthcareContext } from './mcp/mcpIntegration';
import { medicalDocumentPipeline, MedGemmaExtractionOutput } from './medgemma/medicalDocumentPipeline';
import { extractTextFromPdfBytes } from './doctorAssistantEngine';

export const FIXED_LLM_TEMPERATURE = 0.1;

export interface LiveBiomarkerAnalysisInput {
  reportId: string;
  reportTitle: string;
  reportType: string;
  patientId: string;
  rawText?: string;
  fileUrl?: string;
  mimeType?: string;
  language?: 'en' | 'te' | 'hi';
  previousReports?: Array<{ title: string; date: string; rawText: string }>;
}

export interface BiomarkerComparisonDelta {
  testName: string;
  currentValue: number;
  previousValue: number;
  delta: number;
  unit: string;
  previousDate: string;
  trend: 'improved' | 'worsened' | 'unchanged';
}

/**
 * Compares current biomarkers against previous biomarkers with strict unit validation.
 * Converts common clinical unit pairs (e.g. mmol/L <-> mg/dL) when safe; skips incompatible units.
 */
export function computeBiomarkerComparisons(
  currentBiomarkers: LabBiomarker[],
  previousBiomarkers: LabBiomarker[],
  previousDate: string
): BiomarkerComparisonDelta[] {
  const comparisons: BiomarkerComparisonDelta[] = [];

  for (const curr of currentBiomarkers) {
    const currUnitNorm = normalizeBiomarkerUnit(curr.unit);
    const matches = previousBiomarkers.filter(
      (p) => p.testName.toLowerCase() === curr.testName.toLowerCase()
    );
    if (matches.length === 0) continue;

    // Prefer exact normalized unit match; otherwise attempt a validated clinical unit conversion
    const exactUnitMatch = matches.find((p) => normalizeBiomarkerUnit(p.unit) === currUnitNorm);
    const candidate = exactUnitMatch ?? matches[0];
    const comparablePrevValue = exactUnitMatch
      ? exactUnitMatch.value
      : convertBiomarkerUnit(curr.testName, candidate.value, candidate.unit, curr.unit);

    if (comparablePrevValue === null) {
      // Skip comparison when units are incompatible and no standard conversion is defined
      continue;
    }

    const delta = Number((curr.value - comparablePrevValue).toFixed(2));
    const currDist =
      curr.value > curr.referenceRange.max
        ? curr.value - curr.referenceRange.max
        : curr.value < curr.referenceRange.min
          ? curr.referenceRange.min - curr.value
          : 0;
    const prevDist =
      comparablePrevValue > curr.referenceRange.max
        ? comparablePrevValue - curr.referenceRange.max
        : comparablePrevValue < curr.referenceRange.min
          ? curr.referenceRange.min - comparablePrevValue
          : 0;

    comparisons.push({
      testName: curr.testName,
      currentValue: curr.value,
      previousValue: comparablePrevValue,
      delta,
      unit: curr.unit,
      previousDate,
      trend: delta === 0 ? 'unchanged' : currDist < prevDist ? 'improved' : 'worsened',
    });
  }

  return comparisons;
}

export interface PipelineStageTelemetry {
  stage: 'ocr_medgemma' | 'mcp_context' | 'medical_rag' | 'a2a_orchestration' | 'llm_synthesis' | 'fact_check';
  label: string;
  status: 'completed' | 'fallback';
  latencyMs: number;
  detail: string;
}

export interface LiveBiomarkerAnalysisResult {
  analysisId: string;
  reportId: string;
  temperatureUsed: number;
  language: 'en' | 'te' | 'hi';
  extractedSummary: ExtractedReportSummary;
  medGemmaExtraction: MedGemmaExtractionOutput;
  mcpContext: MCPHealthcareContext;
  mcpToolsInvoked: string[];
  ragResponse: MedicalRagResponse;
  a2aWorkflow: {
    workflowId: string;
    agentsExecuted: number;
    triageAcuity: string;
    consensusDecision: string;
    auditTrailCount: number;
    latencyMs: number;
  };
  narrative: string;
  citations: MedicalRagResponse['citations'];
  factCheck: HallucinationCheckResult;
  comparisons: BiomarkerComparisonDelta[];
  pipelineTrace: PipelineStageTelemetry[];
  totalLatencyMs: number;
}

/**
 * Extracts readable clinical text from an uploaded report's data URL (text/PDF) when rawText is not already cached.
 */
export function decodeUploadedReportContent(rawText?: string, fileUrl?: string): string {
  if (rawText && rawText.trim().length > 0) {
    return rawText.trim();
  }
  if (!fileUrl || !fileUrl.startsWith('data:')) {
    return '';
  }

  try {
    const commaIdx = fileUrl.indexOf(',');
    if (commaIdx === -1) return '';
    const header = fileUrl.slice(5, commaIdx).toLowerCase();
    const payload = fileUrl.slice(commaIdx + 1);
    const isBase64 = header.includes(';base64');

    if (header.startsWith('text/')) {
      return isBase64 ? decodeURIComponent(escape(atob(payload))) : decodeURIComponent(payload);
    }

    if (header.startsWith('application/pdf') && isBase64 && typeof atob === 'function') {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return extractTextFromPdfBytes(bytes).text;
    }
  } catch {
    // Ignore decode failure for binary/image URLs
  }
  return '';
}

function buildStructuredClinicalNarrative(
  reportTitle: string,
  reportType: string,
  summary: ExtractedReportSummary,
  ragResponse: MedicalRagResponse,
  a2aConsensus: string
): string {
  if (summary.biomarkers.length === 0) {
    return [
      `Key Findings (${reportTitle} — ${reportType}): No structured numeric biomarkers were detected in the uploaded report content.`,
      `Clinical Context: ${ragResponse.answer}`,
      `Care Coordination Consensus: ${a2aConsensus}`,
    ].join('\n\n');
  }

  const abnormal = summary.biomarkers.filter((b) => b.status === 'high' || b.status === 'low' || b.status === 'critical');
  const unknown = summary.biomarkers.filter((b) => b.status === 'unknown');
  const normal = summary.biomarkers.filter((b) => b.status === 'normal');

  const keyFindingsLine = `Key Findings (${reportTitle} — ${reportType}): Identified ${summary.biomarkers.length} biomarker(s) from the uploaded report (${normal.length} within reference range, ${abnormal.length} out-of-range${unknown.length > 0 ? `, ${unknown.length} unverified due to unit mismatch` : ''}).`;
  const abnormalSection =
    abnormal.length > 0
      ? `Abnormal Results: ${abnormal
          .map((b) => `${b.testName} is ${b.value} ${b.unit} [${b.status.toUpperCase()}, ref ${b.referenceRange.display}] — ${b.clinicalRecommendation}`)
          .join('; ')}.`
      : 'Abnormal Results: None — all range-verified parameters fall within standard reference ranges.';
  const unverifiedSection =
    unknown.length > 0
      ? `Unit-Mismatch Warnings (Manual Review Required): ${unknown
          .map((b) => `${b.testName} (${b.value} ${b.unit})`)
          .join(', ')}.`
      : '';
  const normalSection =
    normal.length > 0
      ? `Within-Range Parameters: ${normal.map((b) => `${b.testName} (${b.value} ${b.unit})`).join(', ')}.`
      : '';
  const evidenceSection = `Evidence-Based Context: ${ragResponse.answer}`;
  const consensusSection = `A2A Clinical Consensus: ${a2aConsensus}`;

  return [keyFindingsLine, abnormalSection, unverifiedSection, normalSection, evidenceSection, consensusSection]
    .filter(Boolean)
    .join('\n\n');
}

export async function runLiveBiomarkerAnalysis(
  input: LiveBiomarkerAnalysisInput
): Promise<LiveBiomarkerAnalysisResult> {
  const overallStart = Date.now();
  const language = input.language || 'en';
  const temperatureUsed = FIXED_LLM_TEMPERATURE;
  const pipelineTrace: PipelineStageTelemetry[] = [];
  const mcpToolsInvoked: string[] = [];

  // 1. OCR + MedGemma Extraction exclusively from uploaded report content
  const s1Start = Date.now();
  let decodedContent = decodeUploadedReportContent(input.rawText, input.fileUrl);
  if (!decodedContent && typeof window !== 'undefined' && input.fileUrl && /^(https?:|blob:)/i.test(input.fileUrl)) {
    try {
      const resp = await fetch(input.fileUrl);
      if (resp.ok) {
        const ctype = (resp.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('text/') || ctype.includes('csv')) {
          decodedContent = (await resp.text()).slice(0, 20000);
        } else if (ctype.includes('pdf') || input.fileUrl.toLowerCase().includes('.pdf')) {
          const buf = await resp.arrayBuffer();
          decodedContent = extractTextFromPdfBytes(new Uint8Array(buf)).text.slice(0, 20000);
        }
      }
    } catch {
      // Remote fetch may be blocked by CORS; continue with available text
    }
  }
  const sourceText = decodedContent || input.reportTitle || '';
  const format = input.fileUrl?.toLowerCase().endsWith('.pdf')
    ? 'pdf'
    : input.fileUrl?.toLowerCase().endsWith('.png')
      ? 'png'
      : 'jpg';

  const medGemmaExtraction = await medicalDocumentPipeline.processDocument({
    fileName: input.reportTitle || 'report',
    format,
    rawText: sourceText,
    patientId: input.patientId,
  });

  const extractedSummary = extractBiomarkers(
    decodedContent ? `${input.reportTitle}\n${medGemmaExtraction.normalizedText}` : input.reportTitle,
    input.reportTitle
  );

  // Compute longitudinal deltas against previous uploaded reports when supplied (with unit validation/conversion)
  let comparisons: BiomarkerComparisonDelta[] = [];
  if (input.previousReports && input.previousReports.length > 0) {
    const sortedReports = [...input.previousReports].sort((a, b) => {
      const tb = new Date(b.date).getTime();
      const ta = new Date(a.date).getTime();
      return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
    });
    const latestPrev = sortedReports[0];
    const prevSummary = extractBiomarkers(latestPrev.rawText, latestPrev.title);
    comparisons = computeBiomarkerComparisons(
      extractedSummary.biomarkers,
      prevSummary.biomarkers,
      latestPrev.date
    );
  }
  pipelineTrace.push({
    stage: 'ocr_medgemma',
    label: 'OCR + MedGemma Extraction',
    status: 'completed',
    latencyMs: Date.now() - s1Start,
    detail: `Classified as ${medGemmaExtraction.documentType} (${extractedSummary.biomarkers.length} biomarkers extracted)`,
  });

  // 2. MCP Standardized Tool Calls & Context Versioning
  const s2Start = Date.now();
  for (const b of extractedSummary.biomarkers.slice(0, 6)) {
    await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: `loinc-${b.testName}`,
      method: 'tools/call',
      params: { name: 'loinc_lab_mapper', arguments: { testName: b.testName } },
    });
    await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: `interp-${b.testName}`,
      method: 'tools/call',
      params: { name: 'lab_biomarker_interpreter', arguments: { testName: b.testName, value: b.value } },
    });
  }
  mcpToolsInvoked.push('loinc_lab_mapper', 'lab_biomarker_interpreter');

  const mcpContext = mcpBridge.saveContextVersion({
    contextId: `mcp-report-${input.reportId}`,
    patientId: input.patientId,
    hospitalId: 'hosp_olmera_main',
    modelTarget: 'medgemma-olmera',
    clinicalSummary:
      extractedSummary.biomarkers.length > 0
        ? `${input.reportTitle} (${input.reportType}): ${extractedSummary.biomarkers
            .map((b) => `${b.testName}=${b.value}${b.unit}[${b.status}]`)
            .join(', ')}`
        : `${input.reportTitle} (${input.reportType}): ${sourceText.slice(0, 200)}`,
    activeMedications: medGemmaExtraction.structuredData.medications.map((m) => `${m.name} ${m.dosage}`),
    allergies: [],
    conditions: medGemmaExtraction.structuredData.conditions.map((c) => c.name),
    metadata: {
      reportId: input.reportId,
      reportType: input.reportType,
      temperature: temperatureUsed,
    },
  });
  pipelineTrace.push({
    stage: 'mcp_context',
    label: 'MCP Context & Tools',
    status: 'completed',
    latencyMs: Date.now() - s2Start,
    detail: `Context v${mcpContext.version} saved; ${mcpToolsInvoked.length} MCP tools executed`,
  });

  // 3. Medical RAG Grounding
  const s3Start = Date.now();
  const ragQueryText =
    extractedSummary.biomarkers.length > 0
      ? `${input.reportTitle} ${extractedSummary.biomarkers.map((b) => `${b.testName} ${b.status}`).join(' ')}`
      : `${input.reportTitle} ${input.reportType} ${sourceText.slice(0, 200)}`;
  const ragResponse = await medicalRagService.query(ragQueryText, { topK: 3 });

  await mcpBridge.handleRequest({
    jsonrpc: '2.0',
    id: 'mcp-rag',
    method: 'tools/call',
    params: { name: 'medical_rag_query', arguments: { query: ragQueryText } },
  });
  mcpToolsInvoked.push('medical_rag_query');

  pipelineTrace.push({
    stage: 'medical_rag',
    label: 'Medical RAG Grounding',
    status: 'completed',
    latencyMs: Date.now() - s3Start,
    detail: `Retrieved ${ragResponse.citations.length} current guidelines (PHI redacted: ${ragResponse.phiRedacted})`,
  });

  // 4. A2A Multi-Agent Care Workflow
  const s4Start = Date.now();
  const a2aResult = await a2aFramework.orchestratePatientCareWorkflow({
    patientId: input.patientId,
    chiefComplaint: `${input.reportType}: ${input.reportTitle}`,
    symptoms:
      extractedSummary.criticalAlerts.length > 0
        ? extractedSummary.criticalAlerts
        : [`Diagnostic review: ${input.reportTitle}`],
    activeMedications: medGemmaExtraction.structuredData.medications.map((m) => m.name),
    allergies: [],
  });
  pipelineTrace.push({
    stage: 'a2a_orchestration',
    label: 'A2A 5-Agent Collaboration',
    status: 'completed',
    latencyMs: Date.now() - s4Start,
    detail: `${Object.keys(a2aResult.agentResponses).length} agents coordinated (${a2aResult.auditTrailCount} encrypted audit msgs)`,
  });

  // 5. LLM Synthesis at fixed temperature = 0.1
  const s5Start = Date.now();
  const evidenceBlock = ragResponse.retrievedSources
    .map((s, i) => `[${i + 1}] ${s.title} (${s.citationRef}): ${s.excerpt}`)
    .join('\n');

  let narrative = '';
  let llmStatus: 'completed' | 'fallback' = 'completed';

  if (typeof window !== 'undefined') {
    try {
      const router = SmartLLMRouter.getInstance();
      const biomarkerLines =
        extractedSummary.biomarkers.length > 0
          ? extractedSummary.biomarkers
              .map((b) => `- ${b.testName}: ${b.value} ${b.unit} (Ref: ${b.referenceRange.display}, Status: ${b.status})`)
              .join('\n')
          : 'No numeric biomarkers detected in uploaded report text.';

      const prompt = `Generate a structured Clinical Narrative Summary for this uploaded health report "${input.reportTitle}" (${input.reportType}) in ${
        language === 'te' ? 'Telugu (తెలుగు)' : language === 'hi' ? 'Hindi (हिंदी)' : 'English'
      }.

Uploaded Report Content Excerpt:
${sourceText.slice(0, 1500)}

Extracted Biomarkers:
${biomarkerLines}

A2A Consensus: ${a2aResult.consensus.finalDecision}

Verified Medical RAG Evidence (cite using [1], [2], [3]):
${evidenceBlock}

Structure the summary with: Key Findings, Abnormal Results, Clinical Context, and Follow-up Guidance. Derive all values strictly from the uploaded report above and never invent numbers.`;

      const llmRes = await router.completePrompt({
        prompt,
        systemInstruction:
          'You are Olmera AI Clinical Pathologist. Synthesize a factual Clinical Narrative Summary derived strictly from the uploaded health report and RAG evidence. Include inline citations [1], [2].',
        temperature: FIXED_LLM_TEMPERATURE,
        maxTokens: 900,
        taskType: 'clinical_summary',
      });
      narrative = llmRes.content;
    } catch {
      llmStatus = 'fallback';
    }
  } else {
    llmStatus = 'fallback';
  }

  if (!narrative) {
    narrative = buildStructuredClinicalNarrative(
      input.reportTitle,
      input.reportType,
      extractedSummary,
      ragResponse,
      a2aResult.consensus.finalDecision
    );
  }

  pipelineTrace.push({
    stage: 'llm_synthesis',
    label: 'Clinical Narrative Synthesis',
    status: llmStatus,
    latencyMs: Date.now() - s5Start,
    detail: `Fixed temperature ${FIXED_LLM_TEMPERATURE} applied`,
  });

  // 6. Hallucination & Fact-Checking Layer (grounded against RAG guidelines + uploaded report values)
  const s6Start = Date.now();
  const reportGroundingSource = {
    docId: `uploaded-report-${input.reportId}`,
    chunkId: `uploaded-report-${input.reportId}::full`,
    title: input.reportTitle,
    source: 'Uploaded Health Report',
    citationRef: input.reportId,
    evidenceLevel: 'institutional' as const,
    publicationYear: 2026,
    similarityScore: 1,
    clinicalRankScore: 1,
    excerpt: `${sourceText} ${extractedSummary.biomarkers
      .map((b) => `${b.testName} ${b.value} ${b.unit} ${b.referenceRange.display} ${b.status}`)
      .join(' ')}`,
  };
  const groundingSources = [...ragResponse.retrievedSources, reportGroundingSource];

  let factCheck = medicalRagService.verifyFactuality(narrative, groundingSources);
  if (factCheck.hallucinationDetected && groundingSources.length > 0) {
    narrative = buildStructuredClinicalNarrative(
      input.reportTitle,
      input.reportType,
      extractedSummary,
      ragResponse,
      a2aResult.consensus.finalDecision
    );
    factCheck = medicalRagService.verifyFactuality(narrative, groundingSources);
  }
  pipelineTrace.push({
    stage: 'fact_check',
    label: 'RAG Fact-Check & Grounding',
    status: 'completed',
    latencyMs: Date.now() - s6Start,
    detail: `Groundedness ${(factCheck.groundednessScore * 100).toFixed(0)}%, Hallucinations: ${
      factCheck.hallucinationDetected ? 'Flagged' : 'None'
    }`,
  });

  return {
    analysisId: `live-${Date.now().toString(36)}`,
    reportId: input.reportId,
    temperatureUsed,
    language,
    extractedSummary,
    medGemmaExtraction,
    mcpContext,
    mcpToolsInvoked,
    ragResponse,
    a2aWorkflow: {
      workflowId: a2aResult.workflowId,
      agentsExecuted: Object.keys(a2aResult.agentResponses).length,
      triageAcuity: String(a2aResult.agentResponses.triage.result.acuityLevel || 'ESI-3/4 Standard'),
      consensusDecision: a2aResult.consensus.finalDecision,
      auditTrailCount: a2aResult.auditTrailCount,
      latencyMs: a2aResult.totalLatencyMs,
    },
    narrative,
    citations: ragResponse.citations,
    factCheck,
    comparisons,
    pipelineTrace,
    totalLatencyMs: Date.now() - overallStart,
  };
}

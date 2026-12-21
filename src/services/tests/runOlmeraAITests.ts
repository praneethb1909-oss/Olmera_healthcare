/**
 * Olmera Healthcare - AI & Healthcare Technology Implementation Test Suite
 * Validates all 5 pillars:
 * 1. Medical RAG (Retrieval-Augmented Generation)
 * 2. Agent-to-Agent (A2A) Communication
 * 3. Model Context Protocol (MCP) Integration
 * 4. OCR + MedGemma Medical Document Processing
 * 5. HL7 FHIR R4/R5 Bidirectional Integration
 */

if (typeof globalThis.localStorage === 'undefined') {
  const memStore = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => memStore.get(key) || null,
    setItem: (key: string, value: string) => memStore.set(key, String(value)),
    removeItem: (key: string) => memStore.delete(key),
    clear: () => memStore.clear(),
  };
}

import fs from 'node:fs';
import path from 'node:path';
import {
  MedicalRAGService,
  medicalRagService,
  redactPhiForRag,
  type IndexedMedicalChunk,
  type PatientRagChunkStore,
} from '../ai/rag/medicalRagService';
import { a2aFramework } from '../ai/a2a/a2aFramework';
import { mcpBridge, MCP_PROTOCOL_VERSION } from '../ai/mcp/mcpIntegration';
import { medicalDocumentPipeline } from '../ai/medgemma/medicalDocumentPipeline';
import { fhirSyncEngine, OlmeraClinicalRecord, SmartFhirAuthContext } from '../clinical/fhirSyncEngine';
import {
  runLiveBiomarkerAnalysis,
  FIXED_LLM_TEMPERATURE,
  computeBiomarkerComparisons,
  convertBiomarkerUnit,
} from '../ai/liveBiomarkerAnalysis';
import { extractBiomarkers } from '../ai/reportExtractor';
import { callKumoUpstream, KUMO_REQUEST_TIMEOUT_MS } from '../../../api/kumo-predict';
import { fetchOcrProviderJson, OCR_PROVIDER_TIMEOUT_MS } from '../../../api/ocr';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS\x1b[0m: ${message}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL\x1b[0m: ${message}`);
    failed++;
  }
}

async function runOlmeraAITestSuite() {
  console.log('\n==============================================================');
  console.log('  OLMERA AI & HEALTHCARE TECHNOLOGY - 5-PILLAR TEST SUITE');
  console.log('==============================================================\n');

  // 1. Medical RAG Tests
  console.log('\x1b[36m[1/5] Testing Medical RAG Service...\x1b[0m');
  {
    assert(medicalRagService.getIndexedDocumentCount() >= 8, 'Curated medical KB indexed (>=8 current documents)');

    const phiCheck = redactPhiForRag(
      'Patient Name: Rohan Verma, email rohan@example.com, phone +91 9876543210 has HTN and T2DM.'
    );
    assert(phiCheck.phiRedacted && phiCheck.redactionCount >= 3, 'HIPAA/GDPR PHI redaction strips name, email, and phone');
    assert(!phiCheck.sanitized.includes('rohan@example.com'), 'Raw email removed from sanitized RAG query');

    const ragRes = await medicalRagService.query('First-line pharmacotherapy and BP target for hypertension (HTN)');
    assert(ragRes.citations.length > 0, 'Medical RAG returns evidence-based citations');
    assert(
      ragRes.retrievedSources[0].docId === 'aha-acc-htn-2024',
      'Top retrieved guideline for HTN is current ACC/AHA 2024'
    );
    assert(ragRes.guidelineValidation.supersededExcludedCount >= 1, 'Superseded JNC 8 guideline excluded from index');
    assert(ragRes.factCheck.passed && !ragRes.factCheck.hallucinationDetected, 'Hallucination check passes on grounded output');
    assert(ragRes.latencyMs < 2000, `RAG latency (${ragRes.latencyMs}ms) is under 2000ms SLA`);

    const hallucinationProbe = medicalRagService.verifyFactuality(
      'Administer 950 mg of magic compound daily for blood pressure.',
      ragRes.retrievedSources
    );
    assert(
      hallucinationProbe.hallucinationDetected && hallucinationProbe.dosageMismatchFlags.length > 0,
      'Hallucination layer flags unverified dosage claim'
    );
  }

  // 2. Agent-to-Agent (A2A) Communication Tests
  console.log('\n\x1b[36m[2/5] Testing Agent-to-Agent (A2A) Communication Framework...\x1b[0m');
  {
    const profiles = a2aFramework.getAgentProfiles();
    assert(profiles.length === 5, 'All 5 specialized healthcare A2A agent profiles registered');

    // Async priority queuing test
    await a2aFramework.enqueueAsync({
      workflowId: 'wf-priority-test',
      fromAgent: 'triage',
      toAgent: 'administrative_coordination',
      priority: 'low',
      intent: 'routine_scheduling',
      payload: { acuityLevel: 'ESI-4' },
    });
    await a2aFramework.enqueueAsync({
      workflowId: 'wf-priority-test',
      fromAgent: 'triage',
      toAgent: 'diagnosis_support',
      priority: 'critical',
      intent: 'urgent_differential',
      payload: { chiefComplaint: 'chest pain' },
    });
    const drained = await a2aFramework.drainAsyncQueue();
    assert(drained.length === 2 && drained[0].responderAgent === 'diagnosis_support', 'Async priority queue delivers critical message before low priority');

    // Full 5-agent coordinated workflow with DDI safety conflict resolution
    const workflow = await a2aFramework.orchestratePatientCareWorkflow({
      patientId: 'pt_a2a_01',
      chiefComplaint: 'Severe knee pain and hypertension',
      symptoms: ['joint swelling', 'elevated blood pressure'],
      activeMedications: ['Warfarin 5mg', 'Lisinopril 10mg'],
      allergies: ['Penicillin'],
      proposedMedication: 'Ibuprofen 400mg',
      vitals: { bpSystolic: 148, bpDiastolic: 92, spo2: 98 },
    });

    assert(Object.keys(workflow.agentResponses).length === 5, 'Coordinated workflow executed all 5 distinct agent types');
    assert(workflow.consensus.vetoTriggered === true, 'Medication Reconciliation safety veto triggered on Warfarin + Ibuprofen DDI');
    assert(workflow.totalLatencyMs < 500, `A2A workflow latency (${workflow.totalLatencyMs}ms) is sub-500ms`);
    assert(workflow.auditTrailCount >= 5, 'All inter-agent communications recorded in audit log');
    const logs = a2aFramework.getAuditLogs(workflow.workflowId);
    assert(logs.every((l) => l.deliveryStatus === 'acknowledged'), '100% of A2A messages acknowledged');

    // Verify human approval status persists onto SharedCareContext
    assert(
      workflow.context.approvalStatus === 'pending_physician_review' && workflow.context.humanApprovalRequired === true,
      'Vetoed A2A workflow persists pending_physician_review on SharedCareContext'
    );
    const approvalRes = a2aFramework.recordHumanApproval({
      workflowId: workflow.workflowId,
      reviewerId: 'doc-sr-02',
      reviewerName: 'Dr. D. Abhilash Naidu',
      decision: 'approved',
      notes: 'Substituted Ibuprofen with Acetaminophen 500mg PRN.',
    });
    const updatedCtx = a2aFramework.getSharedContext(workflow.workflowId);
    assert(
      approvalRes.recorded &&
        updatedCtx?.approvalStatus === 'approved' &&
        updatedCtx?.humanApprovalRequired === false,
      'recordHumanApproval persists approved status and clears humanApprovalRequired on SharedCareContext'
    );

    const modWorkflow = await a2aFramework.orchestratePatientCareWorkflow({
      patientId: 'pt_a2a_mod',
      chiefComplaint: 'Severe knee pain',
      symptoms: ['joint swelling'],
      activeMedications: ['Warfarin 5mg'],
      allergies: [],
      proposedMedication: 'Ibuprofen 400mg',
    });
    const modRes = a2aFramework.recordHumanApproval({
      workflowId: modWorkflow.workflowId,
      reviewerId: 'doc-sr-02',
      reviewerName: 'Dr. D. Abhilash Naidu',
      decision: 'modified',
      notes: 'Replaced NSAID with topical diclofenac alternative after review.',
    });
    const modCtx = a2aFramework.getSharedContext(modWorkflow.workflowId);
    assert(
      modRes.recorded &&
        modCtx?.approvalStatus === 'modified' &&
        modCtx?.humanApprovalRequired === false,
      'recordHumanApproval persists modified decision and clears humanApprovalRequired so workflow is not stuck'
    );

    // Durable, tamper-evident audit ledger (survives restarts, detects alteration)
    assert(
      logs.every((l) => typeof l.checksum === 'string' && l.checksum.length > 0 && l.previousChecksum.length > 0),
      'Every audit entry carries a tamper-evident checksum chained to its predecessor'
    );
    const integrity = await a2aFramework.verifyAuditIntegrity();
    assert(integrity.valid === true, 'Audit-log checksum chain verifies as intact');

    const a2aSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'services', 'ai', 'a2a', 'a2aFramework.ts'), 'utf8');
    assert(!a2aSrc.includes('olmera-a2a-broker-session-key-2026'), 'A2A broker secret is no longer hardcoded in source');
    assert(a2aSrc.includes('A2A_BROKER_SECRET'), 'A2A broker secret is sourced from an environment variable');
    assert(a2aSrc.includes("collection(db, 'a2a_audit_logs')"), 'A2A audit logs persist to a durable Firestore collection');
  }

  // 3. Model Context Protocol (MCP) Integration Tests
  console.log('\n\x1b[36m[3/5] Testing Model Context Protocol (MCP) Integration...\x1b[0m');
  {
    const initRes = await mcpBridge.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert((initRes.result as any)?.protocolVersion === MCP_PROTOCOL_VERSION, 'MCP initialize returns compliant protocol version');

    const listRes = await mcpBridge.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (listRes.result as any)?.tools || [];
    assert(tools.length >= 15, `MCP exposes ${tools.length} standardized healthcare tools (>=15 required)`);

    const ddiCall = await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'ddi_interaction_checker', arguments: { medications: ['Warfarin', 'Ibuprofen'] } },
    });
    assert((ddiCall.result as any)?.structuredContent?.safe === false, 'MCP tools/call executes DDI safety tool accurately');

    // Context serialization + SHA-256 zero-corruption check + versioning
    const v1 = mcpBridge.saveContextVersion({
      contextId: 'ctx-pt-101',
      patientId: 'pt-101',
      hospitalId: 'hosp_olmera',
      modelTarget: 'medgemma-olmera',
      clinicalSummary: 'Initial diabetes intake',
      activeMedications: ['Metformin 500mg'],
      allergies: [],
      conditions: ['Type 2 Diabetes'],
      metadata: {},
    });
    const v2 = mcpBridge.saveContextVersion({
      contextId: 'ctx-pt-101',
      patientId: 'pt-101',
      hospitalId: 'hosp_olmera',
      modelTarget: 'medgemma-olmera',
      clinicalSummary: 'Updated with HbA1c 7.8%',
      activeMedications: ['Metformin 500mg'],
      allergies: [],
      conditions: ['Type 2 Diabetes'],
      metadata: { hba1c: 7.8 },
    });
    assert(v1.version === 1 && v2.version === 2, 'MCP context versioning increments monotonically');

    const serialized = await mcpBridge.serializeContext(v2);
    const deserialized = await mcpBridge.deserializeContext(serialized);
    assert(deserialized.patientId === 'pt-101' && deserialized.version === 2, 'MCP context roundtrips with zero data corruption');

    let tamperDetected = false;
    try {
      await mcpBridge.deserializeContext({
        ...serialized,
        payloadJson: serialized.payloadJson.replace('pt-101', 'pt-999'),
      });
    } catch {
      tamperDetected = true;
    }
    assert(tamperDetected, 'MCP context deserialization rejects tampered/corrupted payload via SHA-256');

    // Legacy HL7v2 translation
    const hl7Ctx = mcpBridge.translateLegacyToMCPContext(
      'hl7v2',
      'MSH|^~\\&|LAB|HOSP|OLMERA|20261216||ORU^R01|123|P|2.5\nPID|1||PT8821^^^OLM||Verma^Rohan\nOBX|1|NM|4548-4^HbA1c||7.9|%'
    );
    assert(hl7Ctx.patientId === 'PT8821' && hl7Ctx.conditions[0].includes('HbA1c'), 'Legacy HL7v2 message translated to MCP context');
  }

  // 4. OCR + MedGemma Document Processing Tests
  console.log('\n\x1b[36m[4/5] Testing OCR + MedGemma Medical Document Pipeline...\x1b[0m');
  {
    const rxResult = await medicalDocumentPipeline.processDocument({
      fileName: 'rx_handwritten_01.jpg',
      format: 'jpg',
      isHandwritten: true,
      rawText: `Olmera Medical Center
Patient Name: Ananya Rao
Age: 46
Gender: Female
Diagnosis: Hypertension, Type 2 Diabetes
Rx:
Tab. Metformin 500mg BD PC for 30 days
Tab. Amlodipine 5mg OD PC for 30 days
Dr. S. Kulkarni`,
    });

    assert(rxResult.documentType === 'handwritten_prescription', 'Classifies handwritten prescription accurately');
    assert(rxResult.ocrConfidence >= 0.95, `OCR confidence (${rxResult.ocrConfidence}) meets high accuracy bar`);
    assert(rxResult.structuredData.medications.length === 2, 'Extracts both medications with dosage and frequency');
    assert(
      rxResult.structuredData.medications[0].rxNormCode === '6809',
      'Aligns extracted Metformin to RxNorm standard code 6809'
    );
    assert(rxResult.fhirBundle.resourceType === 'Bundle', 'Produces aligned HL7 FHIR R4 Bundle from OCR output');
    assert(rxResult.estimatedDocsPerHour >= 50, `Throughput (${rxResult.estimatedDocsPerHour} docs/hr) exceeds 50 docs/hr`);

    const labResult = await medicalDocumentPipeline.processDocument({
      fileName: 'lab_panel_02.pdf',
      format: 'pdf',
      rawText: `Diagnostic Lab Report
Patient Name: Vikram Patel
HbA1c: 8.2 %
Creatinine: 1.5 mg/dL
Hemoglobin: 13.8 g/dL`,
    });
    assert(labResult.documentType === 'lab_result', 'Classifies lab result document accurately');
    assert(labResult.structuredData.labs.length === 3, 'Extracts all 3 lab biomarkers');
    assert(labResult.structuredData.labs[0].flag === 'critical' || labResult.structuredData.labs[0].flag === 'high', 'Flags elevated HbA1c 8.2%');
  }

  // 5. HL7 FHIR R4/R5 Integration Tests
  console.log('\n\x1b[36m[5/5] Testing HL7 FHIR R4/R5 Bidirectional Sync & SMART Auth...\x1b[0m');
  {
    const sampleRecord: OlmeraClinicalRecord = {
      patientId: 'pt-fhir-500',
      fullName: 'Meera Nair',
      gender: 'female',
      birthDate: '1979-04-18',
      conditions: [{ code: 'I10', display: 'Essential hypertension', status: 'active' }],
      medications: [{ code: '17767', name: 'Amlodipine', dosage: '5mg once daily' }],
      observations: [{ code: '4548-4', display: 'HbA1c', value: 6.1, unit: '%' }],
      carePlans: [{ title: 'BP Control Plan', description: 'Low sodium DASH diet + home BP log', status: 'active' }],
    };

    const r5Bundle = fhirSyncEngine.exportToFHIR(sampleRecord, 'R5');
    const strictValidation = fhirSyncEngine.validateStrict(r5Bundle, 'R5');
    assert(strictValidation.valid && strictValidation.referentialIntegrityPassed, 'FHIR R5 bundle passes strict schema & referential integrity validation');

    const imported = fhirSyncEngine.importFromFHIR(r5Bundle);
    assert(
      imported.patientId === 'pt-fhir-500' && imported.carePlans.length === 1 && imported.observations[0].value === 6.1,
      'Bidirectional FHIR -> Olmera import preserves Patient, Observation, and CarePlan'
    );

    const validAuth: SmartFhirAuthContext = {
      clientId: 'olmera-fhir-client',
      bearerToken: 'smart-oauth2-valid-token-xyz',
      scopes: ['system/*.read', 'system/*.write'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    };

    const systems = ['epic_smart_ehr', 'abdm_hie_network', 'quest_lis_lab', 'medplus_pharmacy_system'] as const;
    for (const sys of systems) {
      const syncRes = fhirSyncEngine.synchronizeWithExternalSystem({
        system: sys,
        direction: 'bidirectional',
        record: sampleRecord,
        authContext: validAuth,
        fhirVersion: 'R4',
      });
      assert(syncRes.status === 'success' && syncRes.latencyMs < 1000 && syncRes.accuracyRate === 1.0, `Bidirectional FHIR sync with ${sys} succeeded (<1s, 100% accuracy)`);
    }

    const expiredAuth: SmartFhirAuthContext = {
      ...validAuth,
      expiresAt: new Date(Date.now() - 10_000).toISOString(),
    };
    const blockedSync = fhirSyncEngine.synchronizeWithExternalSystem({
      system: 'epic_smart_ehr',
      direction: 'outbound_push',
      record: sampleRecord,
      authContext: expiredAuth,
    });
    assert(blockedSync.status === 'unauthorized', 'Expired SMART on FHIR token is rejected');
  }

  // 6. Live AI Biomarkers Platform (Fixed T=0.1, No UI Slider, Exclusive Report Extraction)
  console.log('\n\x1b[36m[6/6] Testing Live AI Biomarkers E2E Platform (Fixed T=0.1)...\x1b[0m');
  {
    assert(FIXED_LLM_TEMPERATURE === 0.1, 'Fixed default LLM temperature is locked to 0.1');

    const reportPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/MedicalReportPage.tsx'),
      'utf8'
    );
    assert(
      !reportPageSrc.includes('LLM Precision Temperature') &&
        !reportPageSrc.includes('analysisTemperature') &&
        !reportPageSrc.includes('aria-label="LLM Temperature"') &&
        !reportPageSrc.includes('Deterministic Clinical Mode'),
      'Temperature configuration and Deterministic Clinical Mode labels are completely removed from MedicalReportPage UI'
    );

    const orbitSceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/3d/Biomarker3DOrbitScene.tsx'),
      'utf8'
    );
    assert(
      !/3d plane/i.test(orbitSceneSrc) && !/3d plane/i.test(reportPageSrc),
      'No 3D plane UI elements or labels remain in Biomarker3DOrbitScene or MedicalReportPage'
    );

    const apiLlmSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/llm.ts'), 'utf8');
    assert(
      apiLlmSrc.includes('const temperature = 0.1;') && !apiLlmSrc.includes('body.temperature'),
      'api/llm.ts enforces fixed temperature 0.1 and ignores client temperature overrides'
    );

    // Exclusive extraction: thyroid/vitamin report must NOT fabricate fake glucose/HbA1c
    const thyroidExtracted = extractBiomarkers('TSH: 6.4 uIU/mL\nVitamin D: 18 ng/mL', 'Thyroid & Vitamin Panel');
    assert(
      thyroidExtracted.biomarkers.length === 2 &&
        thyroidExtracted.biomarkers.some((b) => b.testName === 'Tsh' && b.value === 6.4) &&
        !thyroidExtracted.biomarkers.some((b) => b.testName === 'Fasting Blood Glucose'),
      'Biomarker extractor returns exclusively values present in uploaded report'
    );

    // Empty/unstructured report must NOT fabricate fallback biomarkers
    const emptyExtracted = extractBiomarkers('Chest X-Ray: Normal cardiac silhouette.', 'Chest X-Ray');
    assert(
      emptyExtracted.biomarkers.length === 0,
      'Unstructured report without numeric labs returns 0 biomarkers instead of fabricated values'
    );

    // Test data:text/plain;base64 uploaded report decoding + full E2E pipeline
    const uploadedTxtPayload = Buffer.from(
      'Fasting Blood Glucose: 134 mg/dL\nHbA1c: 7.4 %\nSerum Creatinine: 1.4 mg/dL',
      'utf8'
    ).toString('base64');

    const liveRes = await runLiveBiomarkerAnalysis({
      reportId: 'rep-e2e-001',
      reportTitle: 'Serum Creatinine & Glycemic Panel',
      reportType: 'Lab Result',
      patientId: 'P-002',
      fileUrl: `data:text/plain;base64,${uploadedTxtPayload}`,
      language: 'en',
    });

    assert(liveRes.temperatureUsed === 0.1, 'Live biomarker analysis enforces fixed temperature 0.1');
    assert(liveRes.extractedSummary.biomarkers.length === 3, 'Decodes uploaded data URL and extracts all 3 report biomarkers');
    assert(liveRes.narrative.includes('134 mg/dL') && liveRes.narrative.includes('7.4 %'), 'Clinical Narrative Summary directly reflects uploaded report findings');
    assert(liveRes.pipelineTrace.length === 6, 'All 6 pipeline stages executed (OCR, MCP, RAG, A2A, LLM, Fact-Check)');
    assert(liveRes.mcpToolsInvoked.includes('loinc_lab_mapper') && liveRes.mcpToolsInvoked.includes('medical_rag_query'), 'MCP tools invoked during live analysis');
    assert(liveRes.a2aWorkflow.agentsExecuted === 5, 'A2A workflow coordinated all 5 agents');
    assert(liveRes.citations.length > 0, 'Live analysis includes RAG guideline citations');
    assert(liveRes.factCheck.passed && !liveRes.factCheck.hallucinationDetected, 'Live analysis passes RAG fact-check with zero hallucinations');

    // Longitudinal comparison against a previous report
    const withPrev = await runLiveBiomarkerAnalysis({
      reportId: 'rep-e2e-002',
      reportTitle: 'Glycemic Follow-up Panel',
      reportType: 'Lab Result',
      patientId: 'P-002',
      rawText: 'HbA1c: 6.8 %\nFasting Blood Glucose: 118 mg/dL',
      previousReports: [
        { title: 'Older Lab', date: '2026-06-01', rawText: 'HbA1c: 8.5 %\nFasting Blood Glucose: 160 mg/dL' },
        { title: 'Baseline Lab', date: '2026-09-01', rawText: 'HbA1c: 7.4 %\nFasting Blood Glucose: 134 mg/dL' },
      ],
    });
    assert(
      withPrev.comparisons.length === 2 &&
        withPrev.comparisons.every((c) => c.trend === 'improved') &&
        withPrev.comparisons.every((c) => c.previousDate === '2026-09-01'),
      'Longitudinal report comparison sorts previousReports newest-first and uses 2026-09-01 baseline'
    );

    // Biomarker unit validation & conversion regression tests
    const glucoseConverted = convertBiomarkerUnit('Fasting Blood Glucose', 7.4, 'mmol/L', 'mg/dL');
    assert(glucoseConverted !== null && Math.abs(glucoseConverted - 133.33) < 0.05, 'Converts glucose mmol/L to mg/dL accurately');

    const siPrev = extractBiomarkers('Fasting Blood Glucose: 7.4 mmol/L', 'SI Lab');
    assert(
      siPrev.biomarkers[0].value === 7.4 &&
        siPrev.biomarkers[0].unit.toLowerCase() === 'mmol/l' &&
        siPrev.biomarkers[0].status === 'high' &&
        siPrev.criticalAlerts.length === 1,
      'Convertible unit mismatch (glucose mmol/L) validates converted value against benchmark and flags high'
    );

    const incompatibleExtracted = extractBiomarkers('TSH: 3.1 mg/dL', 'Unit Mismatch Lab');
    assert(
      incompatibleExtracted.biomarkers[0].status === 'unknown' &&
        incompatibleExtracted.criticalAlerts.some((a) => a.toLowerCase().includes('unit mismatch')),
      'Incompatible unit mismatch (TSH mg/dL vs uIU/mL) sets status to unknown with warning alert'
    );

    const convCurr = extractBiomarkers('Fasting Blood Glucose: 118 mg/dL', 'Conventional Lab');
    const convertedComps = computeBiomarkerComparisons(convCurr.biomarkers, siPrev.biomarkers, '2026-09-01');
    assert(
      convertedComps.length === 1 &&
        convertedComps[0].delta < 0 &&
        convertedComps[0].trend === 'improved' &&
        convertedComps[0].unit === 'mg/dL',
      'Unit-aware biomarker comparison converts previous mmol/L glucose to mg/dL instead of subtracting raw numbers'
    );

    const incompatiblePrev = [
      { ...convCurr.biomarkers[0], testName: 'TSH', unit: 'mg/dL', value: 2.0 },
    ];
    const incompatibleCurr = [
      { ...convCurr.biomarkers[0], testName: 'TSH', unit: 'uIU/mL', value: 3.1 },
    ];
    const skippedComps = computeBiomarkerComparisons(incompatibleCurr, incompatiblePrev, '2026-09-01');
    assert(
      skippedComps.length === 0,
      'Unit-aware biomarker comparison skips incompatible units with no standard conversion rule'
    );

    // Patient-isolated RAG history indexing & retrieval
    const indexedCount = medicalRagService.indexPatientRecords('P-RAG-TEST', [
      {
        recordId: 'rx-1',
        type: 'prescription',
        title: 'Metformin Initiation',
        date: '2026-10-01',
        content: 'Metformin 500mg twice daily for Type 2 Diabetes mellitus.',
      },
    ]);
    assert(indexedCount === 1, 'Patient record indexed into isolated RAG namespace');
    const ptRag = await medicalRagService.queryWithPatientContext('P-RAG-TEST', 'diabetes metformin', 2);
    assert(ptRag.patientHistorySources.length === 1, 'Patient RAG retrieves authorized patient prescription history');

    // Full HL7 FHIR resource coverage roundtrip
    const fullRecord: OlmeraClinicalRecord = {
      patientId: 'pt-fhir-full',
      fullName: 'Kiran Rao',
      gender: 'male',
      birthDate: '1988-02-11',
      conditions: [{ code: 'I10', display: 'Hypertension', status: 'active' }],
      medications: [{ code: '17767', name: 'Amlodipine', dosage: '5mg once daily' }],
      observations: [{ code: '4548-4', display: 'HbA1c', value: 6.2, unit: '%' }],
      carePlans: [{ title: 'BP Plan', description: 'DASH diet', status: 'active' }],
      practitioners: [{ id: 'doc-1', name: 'Dr. D. Abhilash Naidu', licenseNumber: 'APMC-2014-31204', specialty: 'Internal Medicine' }],
      organization: { id: 'org-1', name: 'Olmera Center for Health', type: 'Hospital' },
      encounters: [{ id: 'enc-1', status: 'finished', classCode: 'AMB', reason: 'Follow-up', date: '2026-12-10' }],
      diagnosticReports: [{ id: 'dr-1', title: 'Glycemic Panel', conclusion: 'Mild elevation' }],
      documentReferences: [{ id: 'doc-ref-1', title: 'Lab PDF', contentType: 'application/pdf', url: 'https://olmera.health/reports/1.pdf' }],
      appointments: [{ id: 'apt-1', status: 'booked', description: 'Cardiology Review', start: '2026-12-22T09:00:00Z' }],
      allergies: [{ substance: 'Penicillin', criticality: 'high', reaction: 'Anaphylaxis' }],
    };
    const fullBundle = fhirSyncEngine.exportToFHIR(fullRecord, 'R4');
    const fullImported = fhirSyncEngine.importFromFHIR(fullBundle);
    assert(
      fullImported.practitioners?.length === 1 &&
        fullImported.organization?.name === 'Olmera Center for Health' &&
        fullImported.encounters?.length === 1 &&
        fullImported.diagnosticReports?.length === 1 &&
        fullImported.documentReferences?.length === 1 &&
        fullImported.appointments?.length === 1 &&
        fullImported.allergies?.length === 1,
      'FHIR R4 roundtrip supports all 12 core clinical resources'
    );

    // Issue 2 Regression: Incremental patient RAG indexing (no overwrites, updates same recordId, cold-start safe)
    const backingMap = new Map<string, IndexedMedicalChunk[]>();
    const testStore: PatientRagChunkStore = {
      async save(pid, chunks) {
        backingMap.set(pid, chunks);
      },
      async load(pid) {
        return backingMap.get(pid) || null;
      },
    };
    const incRag = new MedicalRAGService();
    incRag.setPatientChunkStore(testStore);
    const added1 = await incRag.indexPatientRecordsAsync('P-RAG-INC', [
      {
        recordId: 'rx-1',
        type: 'prescription',
        title: 'Metformin Initiation',
        date: '2026-10-01',
        content: 'Metformin 500mg twice daily for diabetes.',
      },
    ]);
    const added2 = incRag.indexPatientRecords('P-RAG-INC', [
      {
        recordId: 'lab-1',
        type: 'lab_report',
        title: 'HbA1c Lab',
        date: '2026-11-01',
        content: 'HbA1c 7.4% elevated glycemic marker.',
      },
    ]);
    // Flush async fire-and-forget persist
    await new Promise((resolve) => setTimeout(resolve, 10));
    const afterTwo = await incRag.queryWithPatientContext('P-RAG-INC', 'diabetes metformin hba1c', 5);
    assert(
      added1 === 1 &&
        added2 === 1 &&
        afterTwo.patientHistorySources.length === 2 &&
        (backingMap.get('P-RAG-INC')?.length || 0) === 2,
      'indexPatientRecords appends new records incrementally without overwriting existing chunks'
    );

    // Re-indexing existing recordId updates it in place without duplicating
    incRag.indexPatientRecords('P-RAG-INC', [
      {
        recordId: 'rx-1',
        type: 'prescription',
        title: 'Metformin Titration',
        date: '2026-12-01',
        content: 'Metformin 1000mg daily for diabetes.',
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const afterUpdate = backingMap.get('P-RAG-INC') || [];
    assert(
      afterUpdate.length === 2 && afterUpdate.some((c) => c.text.includes('1000mg')),
      'Re-indexing same recordId updates entry in place without losing unrelated records or duplicating'
    );

    // Cold-start instance hydrates persisted chunks before appending batch 3
    const coldRag = new MedicalRAGService();
    coldRag.setPatientChunkStore(testStore);
    await coldRag.indexPatientRecordsAsync('P-RAG-INC', [
      {
        recordId: 'dx-1',
        type: 'diagnosis',
        title: 'Hypertension Diagnosis',
        date: '2026-12-15',
        content: 'Essential hypertension managed with amlodipine.',
      },
    ]);
    assert(
      (backingMap.get('P-RAG-INC')?.length || 0) === 3,
      'indexPatientRecordsAsync hydrates persisted chunks on cold instance before appending new records'
    );

    // Issue 3 Regression: Kumo upstream fetch enforces 30s AbortSignal timeout
    assert(KUMO_REQUEST_TIMEOUT_MS === 30_000, 'Kumo Relational upstream timeout constant is 30 seconds (30000ms)');
    {
      const origFetch = globalThis.fetch;
      const origSetTimeout = globalThis.setTimeout;
      let capturedTimeoutMs = -1;
      let receivedSignal: AbortSignal | undefined;
      try {
        globalThis.setTimeout = ((fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
          if (ms === KUMO_REQUEST_TIMEOUT_MS) {
            capturedTimeoutMs = ms;
            return origSetTimeout(() => fn(...args), 5);
          }
          return origSetTimeout(fn, ms, ...args);
        }) as typeof setTimeout;

        globalThis.fetch = ((_url: any, init?: RequestInit) => {
          receivedSignal = init?.signal as AbortSignal | undefined;
          return new Promise<Response>((_resolve, reject) => {
            if (init?.signal) {
              init.signal.addEventListener('abort', () => {
                const err = new Error('The operation was aborted.');
                err.name = 'AbortError';
                reject(err);
              });
            }
          });
        }) as typeof fetch;

        const kumoRes = await callKumoUpstream({
          endpoint: 'https://example.invalid/kumo',
          apiKey: 'test-key',
          payload: { model: 'kumo-relational' },
        });
        assert(
          capturedTimeoutMs === 30_000 &&
            Boolean(receivedSignal) &&
            receivedSignal!.aborted &&
            kumoRes.ok === false &&
            kumoRes.status === 504 &&
            kumoRes.timedOut === true &&
            (kumoRes.error || '').includes('30000ms'),
          'Kumo upstream fetch aborts unresponsive requests with 30s timeout and returns HTTP 504'
        );
      } finally {
        globalThis.fetch = origFetch;
        globalThis.setTimeout = origSetTimeout;
      }
    }

    // Issue 4 Regression: OCR provider fetches (Google Vision, Gemini Vision, MedGemma) enforce 15s timeout
    assert(OCR_PROVIDER_TIMEOUT_MS === 15_000, 'OCR provider timeout constant is 15 seconds (15000ms)');
    {
      const ocrSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/ocr.ts'), 'utf8');
      const handlerSrc = ocrSrc.slice(ocrSrc.indexOf('export default async function handler'));
      const fetchHelperMatches = handlerSrc.match(/fetchOcrProviderJson\(/g) || [];
      assert(
        fetchHelperMatches.length === 3 && !/\bawait\s+fetch\(/.test(handlerSrc),
        'All 3 external OCR provider calls (Google Vision, Gemini Vision, MedGemma) use fetchOcrProviderJson timeout wrapper'
      );

      const origFetch = globalThis.fetch;
      const origSetTimeout = globalThis.setTimeout;
      try {
        globalThis.setTimeout = ((fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
          if (ms === OCR_PROVIDER_TIMEOUT_MS) {
            return origSetTimeout(() => fn(...args), 5);
          }
          return origSetTimeout(fn, ms, ...args);
        }) as typeof setTimeout;

        globalThis.fetch = ((_url: any, init?: RequestInit) => {
          return new Promise<Response>((_resolve, reject) => {
            if (init?.signal) {
              init.signal.addEventListener('abort', () => {
                const err = new Error('The operation was aborted.');
                err.name = 'AbortError';
                reject(err);
              });
            }
          });
        }) as typeof fetch;

        for (const providerLabel of ['Google Cloud Vision', 'Gemini Vision', 'MedGemma']) {
          const ocrRes = await fetchOcrProviderJson({
            url: 'https://example.invalid/ocr',
            providerLabel,
            init: { method: 'POST' },
          });
          assert(
            ocrRes.ok === false &&
              ocrRes.status === 504 &&
              ocrRes.timedOut === true &&
              (ocrRes.error || '').includes(providerLabel) &&
              (ocrRes.error || '').includes('15000ms'),
            `${providerLabel} fetch aborts on 15s timeout with standardized 504 error`
          );
        }
      } finally {
        globalThis.fetch = origFetch;
        globalThis.setTimeout = origSetTimeout;
      }
    }
  }

  console.log('\n--------------------------------------------------------------');
  console.log(`  RESULTS: ${passed} passed, ${failed} failed`);
  console.log('--------------------------------------------------------------\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runOlmeraAITestSuite().catch((err) => {
  console.error('Test suite crashed:', err);
  process.exit(1);
});

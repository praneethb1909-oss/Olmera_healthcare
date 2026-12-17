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
import { medicalRagService, redactPhiForRag } from '../ai/rag/medicalRagService';
import { a2aFramework } from '../ai/a2a/a2aFramework';
import { mcpBridge, MCP_PROTOCOL_VERSION } from '../ai/mcp/mcpIntegration';
import { medicalDocumentPipeline } from '../ai/medgemma/medicalDocumentPipeline';
import { fhirSyncEngine, OlmeraClinicalRecord, SmartFhirAuthContext } from '../clinical/fhirSyncEngine';
import { runLiveBiomarkerAnalysis, FIXED_LLM_TEMPERATURE } from '../ai/liveBiomarkerAnalysis';
import { extractBiomarkers } from '../ai/reportExtractor';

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

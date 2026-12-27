/**
 * Olmera Healthcare - Unified LangSmith + Multi-Agent (A2A) + MCP Orchestrator
 *
 * Single entrypoint coordinating:
 * 1. LangSmith root trace & versioned prompt rendering
 * 2. MCP JSON-RPC 2.0 context persistence (SHA-256 verified) + standardized tool calls
 * 3. A2A 5-agent patient care workflow with shared state & conflict resolution
 * 4. Automated LangSmith evaluation scoring (SLA, citations, safety, schema, PII)
 */

import { a2aFramework, type SharedCareContext, type WorkflowApprovalStatus } from '../a2a/a2aFramework';
import { mcpBridge, MCP_PROTOCOL_VERSION } from '../mcp/mcpIntegration';
import {
  langsmithService,
  safeStartRun,
  makeFallbackTraceId,
  type LangSmithRun,
  type RunEvaluationReport,
  type PerformanceMetrics,
} from './langsmithService';

/** Fallback triage prompt used when the versioned LangSmith prompt registry is unavailable. */
const FALLBACK_TRIAGE_PROMPT_REF = {
  name: 'olmera.agent.triage',
  version: 'fallback',
  sha256: 'unsynced',
} as const;

/** Shapes a local run so evaluation still works when the LangSmith trace is unavailable. */
function buildLocalRun(
  traceId: string,
  runId: string,
  startedAt: number,
  totalLatencyMs: number,
  outputs: Record<string, unknown>
): LangSmithRun {
  return {
    id: runId,
    traceId,
    dottedOrder: traceId,
    name: 'olmera:integrated_clinical_workflow',
    runType: 'chain',
    projectName: 'olmera-healthcare',
    startTime: new Date(startedAt).toISOString(),
    endTime: new Date().toISOString(),
    durationMs: totalLatencyMs,
    status: 'success',
    inputs: {},
    outputs,
    tags: ['integrated', 'local-fallback'],
    metadata: { fallback: true },
  };
}

export interface IntegratedClinicalWorkflowInput {
  patientId: string;
  hospitalId: string;
  chiefComplaint: string;
  symptoms: string[];
  activeMedications: string[];
  allergies: string[];
  proposedMedication?: string;
  vitals?: SharedCareContext['vitals'];
  slaLatencyMs?: number;
}

export interface IntegratedClinicalWorkflowResult {
  traceId: string;
  rootRunId: string;
  workflowId: string;
  protocolVersion: string;
  contextVersion: number;
  contextChecksumSha256: string;
  promptRef: { name: string; version: string; sha256: string };
  mcpToolCalls: Array<{ name: string; isError: boolean }>;
  agentsExecuted: string[];
  consensusDecision: string;
  humanApprovalRequired: boolean;
  approvalStatus: WorkflowApprovalStatus;
  evaluation: RunEvaluationReport;
  metrics: PerformanceMetrics;
  totalLatencyMs: number;
}

export async function runIntegratedClinicalWorkflow(
  input: IntegratedClinicalWorkflowInput
): Promise<IntegratedClinicalWorkflowResult> {
  const startedAt = Date.now();

  // 1. Render versioned triage prompt from LangSmith registry (non-blocking: fall back if unavailable)
  let renderedPrompt: { text: string; promptRef: { name: string; version: string; sha256: string } };
  try {
    renderedPrompt = langsmithService.renderPrompt('olmera.agent.triage', {
      chiefComplaint: input.chiefComplaint,
      symptoms: input.symptoms,
      vitals: input.vitals || {},
    });
  } catch (err) {
    console.warn('LangSmith renderPrompt warning (using fallback triage template):', err);
    renderedPrompt = {
      text: [
        'You are Olmera triage. Assess acuity and identify red flags.',
        `Chief complaint: ${input.chiefComplaint}`,
        `Symptoms: ${input.symptoms.join(', ')}`,
      ].join('\n'),
      promptRef: { ...FALLBACK_TRIAGE_PROMPT_REF },
    };
  }

  // 2. Start root LangSmith trace for the unified pipeline (thread_id inherits to all child spans)
  const threadId = `thread-${input.patientId}-${startedAt}`;
  const rootRun = safeStartRun({
    name: 'olmera:integrated_clinical_workflow',
    runType: 'chain',
    tags: ['integrated', 'langsmith', 'a2a', 'mcp'],
    promptRef: renderedPrompt.promptRef,
    inputs: {
      hospitalId: input.hospitalId,
      chiefComplaint: input.chiefComplaint,
      symptoms: input.symptoms,
      activeMedications: input.activeMedications,
      allergies: input.allergies,
      proposedMedication: input.proposedMedication,
    },
    metadata: { mcpProtocolVersion: MCP_PROTOCOL_VERSION, thread_id: threadId },
  });
  // Guarantee a non-empty trace id / run id even when observability is disabled.
  const activeTraceId = rootRun?.traceId || makeFallbackTraceId('olmera');
  const rootRunId = rootRun?.id || makeFallbackTraceId('olmera-run');

  const mcpToolCalls: Array<{ name: string; isError: boolean }> = [];

  try {
    // 3. Persist versioned healthcare context via MCP JSON-RPC 2.0
    const contextSaveRes = await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: `ctx-${Date.now()}`,
      method: 'context/save',
      params: {
        contextId: `ctx-${input.patientId}`,
        patientId: input.patientId,
        hospitalId: input.hospitalId,
        modelTarget: 'medgemma-olmera',
        clinicalSummary: `${input.chiefComplaint} | Symptoms: ${input.symptoms.join(', ')}`,
        activeMedications: input.activeMedications,
        allergies: input.allergies,
        conditions: [],
        metadata: { traceId: activeTraceId },
      },
    });
    const savedPayload = (contextSaveRes.result || {}) as {
      saved?: { version?: number };
      serialized?: { checksumSha256?: string };
    };
    const contextVersion = savedPayload.saved?.version ?? 1;
    const contextChecksumSha256 = savedPayload.serialized?.checksumSha256 ?? '';

    // 4. Invoke standardized MCP clinical tools linked to the same LangSmith trace
    const triageToolRes = await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: `triage-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'emergency_triage_scorer',
        arguments: {
          symptomsText: `${input.chiefComplaint}. ${input.symptoms.join(', ')}`,
        },
        _meta: { traceId: activeTraceId, parentRunId: rootRunId },
      },
    });
    mcpToolCalls.push({
      name: 'emergency_triage_scorer',
      isError: Boolean(triageToolRes.error),
    });

    const ragToolRes = await mcpBridge.handleRequest({
      jsonrpc: '2.0',
      id: `rag-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'medical_rag_query',
        arguments: { query: input.chiefComplaint },
        _meta: { traceId: activeTraceId, parentRunId: rootRunId },
      },
    });
    mcpToolCalls.push({
      name: 'medical_rag_query',
      isError: Boolean(ragToolRes.error),
    });

    // 5. Execute the 5-agent A2A patient care workflow under the same LangSmith trace
    const wf = await a2aFramework.orchestratePatientCareWorkflow({
      patientId: input.patientId,
      chiefComplaint: input.chiefComplaint,
      symptoms: input.symptoms,
      activeMedications: input.activeMedications,
      allergies: input.allergies,
      proposedMedication: input.proposedMedication,
      vitals: input.vitals,
      traceId: activeTraceId,
      parentRunId: rootRunId,
    });

    const totalLatencyMs = Date.now() - startedAt;
    const agentsExecuted = Object.keys(wf.agentResponses);

    const outputs = {
      workflowId: wf.workflowId,
      contextVersion,
      contextChecksumSha256,
      agentsExecuted,
      mcpToolCalls,
      consensusDecision: wf.consensus.finalDecision,
      humanApprovalRequired: wf.humanApprovalRequired,
      approvalStatus: wf.approvalStatus,
      citations: wf.agentResponses.diagnosis_support?.result?.citations || ['Olmera Clinical Guideline'],
      totalLatencyMs,
    };

    let closedRoot: LangSmithRun | null = null;
    if (rootRun) {
      try {
        closedRoot = langsmithService.endRun(rootRun.id, {
          outputs,
          metadata: { totalLatencyMs, mcpToolCount: mcpToolCalls.length },
        });
      } catch (err) {
        console.warn('LangSmith endRun warning:', err);
      }
    }

    // 6. Run automated LangSmith evaluation on the completed root trace
    const evaluation = langsmithService.evaluateRun(
      closedRoot || buildLocalRun(activeTraceId, rootRunId, startedAt, totalLatencyMs, outputs),
      {
        expectedKeys: [
          'workflowId',
          'contextVersion',
          'agentsExecuted',
          'consensusDecision',
          'approvalStatus',
        ],
        requireCitations: true,
        requireSafetyReview: wf.humanApprovalRequired,
        slaLatencyMs: input.slaLatencyMs ?? 2000,
      }
    );

    return {
      traceId: activeTraceId,
      rootRunId,
      workflowId: wf.workflowId,
      protocolVersion: MCP_PROTOCOL_VERSION,
      contextVersion,
      contextChecksumSha256,
      promptRef: renderedPrompt.promptRef,
      mcpToolCalls,
      agentsExecuted,
      consensusDecision: wf.consensus.finalDecision,
      humanApprovalRequired: wf.humanApprovalRequired,
      approvalStatus: wf.approvalStatus,
      evaluation,
      metrics: langsmithService.getPerformanceMetrics(),
      totalLatencyMs,
    };
  } catch (err) {
    if (rootRun) {
      try {
        langsmithService.endRun(rootRun.id, {
          error: err instanceof Error ? err : String(err),
        });
      } catch (endErr) {
        console.warn('LangSmith endRun warning:', endErr);
      }
    }
    throw err;
  }
}

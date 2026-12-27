/**
 * Olmera Healthcare - Agent-to-Agent (A2A) Communication Framework
 *
 * Implements:
 * - 5 specialized clinical & operational agents:
 *   triage, diagnosis_support, treatment_planning, medication_reconciliation, administrative_coordination
 * - End-to-end encrypted message broker (AES-256-GCM via E2EEService)
 * - Synchronous and asynchronous priority-queued messaging
 * - Shared care context persistence across multi-agent workflows
 * - Conflict resolution & safety-first consensus building
 * - Tamper-evident audit logging for all inter-agent communications
 */

import { e2eeService, EncryptedHealthEnvelope } from '../../security/e2eeService';
import { evaluateEmergency } from '../emergencyTriage';
import { medicalRagService } from '../rag/medicalRagService';
import {
  safeStartRun,
  safeEndRun,
  safeGetPrompt,
  makeFallbackTraceId,
} from '../observability/langsmithService';
import { db, isFirebaseConfigured } from '../../../lib/firebase';
import { collection, addDoc } from 'firebase/firestore';

export type AgentDomainRole =
  | 'triage'
  | 'diagnosis_support'
  | 'treatment_planning'
  | 'medication_reconciliation'
  | 'administrative_coordination';

export type MessagePriority = 'critical' | 'high' | 'normal' | 'low';
export type CommunicationMode = 'sync' | 'async';

export interface AgentCapabilityProfile {
  agentId: string;
  role: AgentDomainRole;
  displayName: string;
  version: string;
  capabilities: string[];
  supportedSchemas: string[];
  maxConcurrentTasks: number;
  slaLatencyMs: number;
}

export interface A2AMessage<TPayload = Record<string, unknown>> {
  messageId: string;
  correlationId: string;
  workflowId: string;
  schemaVersion: 'olmera.a2a.v1';
  fromAgent: AgentDomainRole;
  toAgent: AgentDomainRole;
  mode: CommunicationMode;
  priority: MessagePriority;
  intent: string;
  timestamp: string;
  encryptedEnvelope?: EncryptedHealthEnvelope;
  payload: TPayload;
}

export interface A2AAgentResponse<TResult = Record<string, unknown>> {
  messageId: string;
  correlationId: string;
  responderAgent: AgentDomainRole;
  status: 'completed' | 'escalated' | 'conflict_flagged' | 'failed';
  latencyMs: number;
  result: TResult;
  confidence: number;
  safetyFlags: string[];
}

export type WorkflowApprovalStatus =
  | 'pending_physician_review'
  | 'auto_cleared'
  | 'approved'
  | 'rejected'
  | 'modified';

export interface SharedCareContext {
  workflowId: string;
  patientId: string;
  createdAt: string;
  updatedAt: string;
  chiefComplaint: string;
  symptoms: string[];
  activeMedications: string[];
  allergies: string[];
  vitals?: {
    bpSystolic?: number;
    bpDiastolic?: number;
    heartRate?: number;
    spo2?: number;
    temperatureF?: number;
  };
  agentOutputs: Partial<Record<AgentDomainRole, Record<string, unknown>>>;
  humanApprovalRequired?: boolean;
  approvalStatus?: WorkflowApprovalStatus;
  consensusDecisions: Array<{
    topic: string;
    resolution: string;
    participatingAgents: AgentDomainRole[];
    resolvedAt: string;
  }>;
}

export interface A2AAuditLogEntry {
  id: string;
  timestamp: string;
  workflowId: string;
  messageId: string;
  fromAgent: AgentDomainRole;
  toAgent: AgentDomainRole;
  mode: CommunicationMode;
  priority: MessagePriority;
  encrypted: boolean;
  deliveryStatus: 'delivered' | 'acknowledged' | 'failed';
  latencyMs: number;
  /** SHA-256 of this record's canonical payload, chained to the previous entry. */
  checksum: string;
  /** Checksum of the preceding audit entry ('GENESIS' for the first record). */
  previousChecksum: string;
}

export interface ConflictProposal {
  agent: AgentDomainRole;
  recommendation: string;
  clinicalRiskScore: number; // 0..10 (higher = riskier)
  safetyVeto?: boolean;
  rationale: string;
}

export interface ConsensusOutcome {
  resolved: boolean;
  winningAgent: AgentDomainRole;
  finalDecision: string;
  vetoTriggered: boolean;
  dissentingNotes: string[];
}

const PRIORITY_RANK: Record<MessagePriority, number> = {
  critical: 4,
  high: 3,
  normal: 2,
  low: 1,
};

export const DEFAULT_AGENT_PROFILES: Record<AgentDomainRole, AgentCapabilityProfile> = {
  triage: {
    agentId: 'agent-triage-01',
    role: 'triage',
    displayName: 'Olmera Triage Agent',
    version: '1.2.0',
    capabilities: ['red_flag_detection', 'acuity_scoring', 'vitals_escalation'],
    supportedSchemas: ['olmera.a2a.v1'],
    maxConcurrentTasks: 50,
    slaLatencyMs: 150,
  },
  diagnosis_support: {
    agentId: 'agent-dx-01',
    role: 'diagnosis_support',
    displayName: 'Olmera Diagnosis Support Agent',
    version: '1.2.0',
    capabilities: ['differential_synthesis', 'rag_guideline_lookup', 'biomarker_correlation'],
    supportedSchemas: ['olmera.a2a.v1'],
    maxConcurrentTasks: 30,
    slaLatencyMs: 300,
  },
  treatment_planning: {
    agentId: 'agent-tx-01',
    role: 'treatment_planning',
    displayName: 'Olmera Treatment Planning Agent',
    version: '1.2.0',
    capabilities: ['care_plan_generation', 'guideline_therapy_selection', 'lifestyle_plan'],
    supportedSchemas: ['olmera.a2a.v1'],
    maxConcurrentTasks: 30,
    slaLatencyMs: 300,
  },
  medication_reconciliation: {
    agentId: 'agent-rx-01',
    role: 'medication_reconciliation',
    displayName: 'Olmera Medication Reconciliation Agent',
    version: '1.2.0',
    capabilities: ['ddi_screening', 'allergy_crosscheck', 'renal_dosing_check'],
    supportedSchemas: ['olmera.a2a.v1'],
    maxConcurrentTasks: 40,
    slaLatencyMs: 200,
  },
  administrative_coordination: {
    agentId: 'agent-admin-01',
    role: 'administrative_coordination',
    displayName: 'Olmera Administrative Coordination Agent',
    version: '1.2.0',
    capabilities: ['appointment_routing', 'follow_up_scheduling', 'fhir_handoff'],
    supportedSchemas: ['olmera.a2a.v1'],
    maxConcurrentTasks: 60,
    slaLatencyMs: 200,
  },
};

declare const require: ((id: string) => any) | undefined;

function getNodeCrypto(): any | null {
  try {
    if (typeof require === 'function') {
      return require('crypto');
    }
  } catch {
    /* ignore in browser/ESM-only environments */
  }
  return null;
}

/**
 * Resolves the A2A broker session key. The key must never be committed to
 * source control: production deploys supply it via the A2A_BROKER_SECRET
 * environment variable (or VITE_A2A_BROKER_SECRET for the client bundle).
 * When unset, an ephemeral per-process key is generated so the end-to-end
 * encryption round-trip still functions without shipping a static secret.
 */
function resolveBrokerSecret(): string {
  const env: Record<string, string | undefined> =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env as Record<string, string | undefined>)
      : typeof process !== 'undefined'
        ? (process.env as Record<string, string | undefined>)
        : {};
  const configured = env.A2A_BROKER_SECRET || env.VITE_A2A_BROKER_SECRET;
  if (configured && configured.trim().length > 0) return configured.trim();

  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    const nodeCrypto = getNodeCrypto();
    if (nodeCrypto?.webcrypto?.getRandomValues) {
      nodeCrypto.webcrypto.getRandomValues(bytes);
    } else if (nodeCrypto?.randomFillSync) {
      nodeCrypto.randomFillSync(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Computes the tamper-evident checksum for an audit record (SHA-256 via WebCrypto
 * or Node.js `crypto.createHash`, with a deterministic fallback if neither is available).
 */
async function computeAuditChecksum(record: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify(record);
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
      const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonical));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* fall through to Node.js crypto */
  }

  try {
    const nodeCrypto =
      getNodeCrypto() ??
      (typeof process !== 'undefined' && process.versions?.node
        ? await import(/* @vite-ignore */ 'node:crypto')
        : null);
    if (nodeCrypto?.createHash) {
      return nodeCrypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    }
  } catch {
    /* fall through to deterministic fallback hash */
  }

  let hash = 0;
  for (let i = 0; i < canonical.length; i++) {
    hash = (hash << 5) - hash + canonical.charCodeAt(i);
    hash |= 0;
  }
  return `chk_${Math.abs(hash).toString(16)}`;
}

type AgentHandler = (
  msg: A2AMessage,
  context: SharedCareContext
) => Promise<Omit<A2AAgentResponse, 'messageId' | 'correlationId' | 'latencyMs'>>;

export class A2ACommunicationFramework {
  private profiles: Map<AgentDomainRole, AgentCapabilityProfile> = new Map();
  private handlers: Map<AgentDomainRole, AgentHandler> = new Map();
  private asyncQueue: Array<{ message: A2AMessage; enqueuedAt: number }> = [];
  private sharedContexts: Map<string, SharedCareContext> = new Map();
  private auditLogs: A2AAuditLogEntry[] = [];
  private brokerSecret: string = resolveBrokerSecret();

  constructor() {
    for (const [role, profile] of Object.entries(DEFAULT_AGENT_PROFILES)) {
      this.profiles.set(role as AgentDomainRole, profile);
    }
    this.registerDefaultHandlers();
  }

  public getAgentProfiles(): AgentCapabilityProfile[] {
    return Array.from(this.profiles.values());
  }

  public getAuditLogs(workflowId?: string): A2AAuditLogEntry[] {
    return workflowId
      ? this.auditLogs.filter((l) => l.workflowId === workflowId)
      : [...this.auditLogs];
  }

  /**
   * Appends a tamper-evident audit record for an inter-agent message. Each
   * entry is checksummed (SHA-256) and chained to its predecessor, then written
   * through to the durable `a2a_audit_logs` Firestore collection when a
   * Firebase project is configured, so records survive server restarts.
   */
  private async recordAuditEntry(
    partial: Omit<A2AAuditLogEntry, 'id' | 'timestamp' | 'checksum' | 'previousChecksum'>
  ): Promise<A2AAuditLogEntry> {
    const previous = this.auditLogs[this.auditLogs.length - 1];
    const base = {
      id: `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      timestamp: new Date().toISOString(),
      ...partial,
      previousChecksum: previous ? previous.checksum : 'GENESIS',
    };
    const entry: A2AAuditLogEntry = { ...base, checksum: await computeAuditChecksum(base) };
    this.auditLogs.push(entry);

    if (isFirebaseConfigured) {
      try {
        await addDoc(collection(db, 'a2a_audit_logs'), entry);
      } catch (err) {
        console.warn('A2A audit log persistence warning:', err);
      }
    }

    return entry;
  }

  /**
   * Recomputes the audit-log checksum chain and reports the first record whose
   * content or chain link no longer matches — surfacing any post-hoc tampering.
   */
  public async verifyAuditIntegrity(): Promise<{ valid: boolean; brokenAt?: string }> {
    let expectedPrev = 'GENESIS';
    for (const entry of this.auditLogs) {
      const { checksum, ...rest } = entry;
      const recomputed = await computeAuditChecksum(rest);
      if (entry.previousChecksum !== expectedPrev || recomputed !== checksum) {
        return { valid: false, brokenAt: entry.id };
      }
      expectedPrev = checksum;
    }
    return { valid: true };
  }

  public getSharedContext(workflowId: string): SharedCareContext | undefined {
    return this.sharedContexts.get(workflowId);
  }

  public createOrUpdateContext(
    workflowId: string,
    init: Omit<SharedCareContext, 'workflowId' | 'createdAt' | 'updatedAt' | 'agentOutputs' | 'consensusDecisions'>
  ): SharedCareContext {
    const existing = this.sharedContexts.get(workflowId);
    const now = new Date().toISOString();
    const ctx: SharedCareContext = existing
      ? { ...existing, ...init, updatedAt: now }
      : {
          workflowId,
          ...init,
          createdAt: now,
          updatedAt: now,
          agentOutputs: {},
          consensusDecisions: [],
        };
    this.sharedContexts.set(workflowId, ctx);
    return ctx;
  }

  private async encryptPayload(payload: Record<string, unknown>): Promise<EncryptedHealthEnvelope | undefined> {
    try {
      return await e2eeService.encryptWithPassphrase(JSON.stringify(payload), this.brokerSecret);
    } catch {
      return undefined;
    }
  }

  private async decryptEnvelope(envelope: EncryptedHealthEnvelope): Promise<Record<string, unknown> | null> {
    try {
      const plain = await e2eeService.decryptWithPassphrase(envelope, this.brokerSecret);
      return JSON.parse(plain) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /**
   * Sends a synchronous encrypted message to a target agent and returns its response.
   */
  public async sendSync(
    params: Omit<A2AMessage, 'messageId' | 'correlationId' | 'schemaVersion' | 'mode' | 'timestamp' | 'encryptedEnvelope'> & {
      correlationId?: string;
      traceId?: string;
      parentRunId?: string;
    }
  ): Promise<A2AAgentResponse> {
    const start = Date.now();
    const messageId = `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const correlationId = params.correlationId || messageId;
    const promptMeta = safeGetPrompt(`olmera.agent.${params.toAgent}`);
    const lsRun = safeStartRun({
      name: `a2a:${params.fromAgent}->${params.toAgent}`,
      runType: 'agent',
      traceId: params.traceId,
      parentRunId: params.parentRunId,
      tags: ['a2a', params.toAgent, params.priority],
      promptRef: promptMeta
        ? { name: promptMeta.name, version: promptMeta.version, sha256: promptMeta.sha256 }
        : undefined,
      inputs: {
        workflowId: params.workflowId,
        intent: params.intent,
        priority: params.priority,
        payload: params.payload,
      },
      metadata: { messageId, correlationId, fromAgent: params.fromAgent, toAgent: params.toAgent },
    });
    // Once the run is started, every exit path (success, handler failure, or a
    // failure in encryption / integrity verification / handler lookup) must close
    // it exactly once, otherwise the run stays 'running' forever.
    let runClosed = false;
    try {
      const encryptedEnvelope = await this.encryptPayload(params.payload);

      const msg: A2AMessage = {
        messageId,
        correlationId,
        workflowId: params.workflowId,
        schemaVersion: 'olmera.a2a.v1',
        fromAgent: params.fromAgent,
        toAgent: params.toAgent,
        mode: 'sync',
        priority: params.priority,
        intent: params.intent,
        timestamp: new Date().toISOString(),
        encryptedEnvelope,
        payload: params.payload,
      };

      // Verify E2EE roundtrip integrity when envelope was generated
      if (msg.encryptedEnvelope) {
        const verified = await this.decryptEnvelope(msg.encryptedEnvelope);
        if (!verified) {
          throw new Error(`E2EE integrity check failed for A2A message ${messageId}`);
        }
      }

      const handler = this.handlers.get(msg.toAgent);
      if (!handler) {
        throw new Error(`No registered handler for A2A agent role: ${msg.toAgent}`);
      }

      const ctx =
        this.sharedContexts.get(msg.workflowId) ||
        this.createOrUpdateContext(msg.workflowId, {
          patientId: String(msg.payload.patientId || 'unknown'),
          chiefComplaint: String(msg.payload.chiefComplaint || ''),
          symptoms: [],
          activeMedications: [],
          allergies: [],
        });

      const rawRes = await handler(msg, ctx);
      const latencyMs = Date.now() - start;

      ctx.agentOutputs[msg.toAgent] = rawRes.result;
      ctx.updatedAt = new Date().toISOString();

      safeEndRun(lsRun, {
        outputs: {
          status: rawRes.status,
          confidence: rawRes.confidence,
          safetyFlags: rawRes.safetyFlags,
          result: rawRes.result,
        },
        metadata: { latencyMs },
      });
      runClosed = true;

      await this.recordAuditEntry({
        workflowId: msg.workflowId,
        messageId: msg.messageId,
        fromAgent: msg.fromAgent,
        toAgent: msg.toAgent,
        mode: 'sync',
        priority: msg.priority,
        encrypted: Boolean(msg.encryptedEnvelope),
        deliveryStatus: 'acknowledged',
        latencyMs,
      });

      return {
        ...rawRes,
        messageId: msg.messageId,
        correlationId: msg.correlationId,
        latencyMs,
      };
    } catch (err) {
      if (!runClosed) {
        safeEndRun(lsRun, { error: err instanceof Error ? err : String(err) });
      }
      throw err;
    }
  }

  /**
   * Enqueues an asynchronous message into the priority-ordered broker queue.
   */
  public async enqueueAsync(
    params: Omit<A2AMessage, 'messageId' | 'correlationId' | 'schemaVersion' | 'mode' | 'timestamp' | 'encryptedEnvelope'>
  ): Promise<{ messageId: string; queuePosition: number }> {
    const messageId = `amsg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const encryptedEnvelope = await this.encryptPayload(params.payload);

    const msg: A2AMessage = {
      messageId,
      correlationId: messageId,
      workflowId: params.workflowId,
      schemaVersion: 'olmera.a2a.v1',
      fromAgent: params.fromAgent,
      toAgent: params.toAgent,
      mode: 'async',
      priority: params.priority,
      intent: params.intent,
      timestamp: new Date().toISOString(),
      encryptedEnvelope,
      payload: params.payload,
    };

    this.asyncQueue.push({ message: msg, enqueuedAt: Date.now() });
    this.asyncQueue.sort((a, b) => PRIORITY_RANK[b.message.priority] - PRIORITY_RANK[a.message.priority]);

    const queuePosition = this.asyncQueue.findIndex((item) => item.message.messageId === messageId) + 1;
    return { messageId, queuePosition };
  }

  /**
   * Processes all queued async messages in strict priority order.
   */
  public async drainAsyncQueue(): Promise<A2AAgentResponse[]> {
    const responses: A2AAgentResponse[] = [];
    while (this.asyncQueue.length > 0) {
      const next = this.asyncQueue.shift();
      if (!next) break;
      const res = await this.sendSync({
        workflowId: next.message.workflowId,
        fromAgent: next.message.fromAgent,
        toAgent: next.message.toAgent,
        priority: next.message.priority,
        intent: next.message.intent,
        payload: next.message.payload,
        correlationId: next.message.correlationId,
      });
      responses.push(res);
    }
    return responses;
  }

  /**
   * Resolves conflicts between competing agent recommendations using safety-first consensus.
   */
  public resolveConflict(proposals: ConflictProposal[]): ConsensusOutcome {
    if (proposals.length === 0) {
      return {
        resolved: false,
        winningAgent: 'triage',
        finalDecision: 'No proposals provided',
        vetoTriggered: false,
        dissentingNotes: [],
      };
    }

    const vetoed = proposals.find((p) => p.safetyVeto);
    if (vetoed) {
      const others = proposals.filter((p) => p.agent !== vetoed.agent).map((p) => `${p.agent}: ${p.rationale}`);
      return {
        resolved: true,
        winningAgent: vetoed.agent,
        finalDecision: vetoed.recommendation,
        vetoTriggered: true,
        dissentingNotes: others,
      };
    }

    // Lowest clinical risk score wins
    const sorted = [...proposals].sort((a, b) => a.clinicalRiskScore - b.clinicalRiskScore);
    const winner = sorted[0];
    return {
      resolved: true,
      winningAgent: winner.agent,
      finalDecision: winner.recommendation,
      vetoTriggered: false,
      dissentingNotes: sorted.slice(1).map((p) => `${p.agent}: ${p.rationale}`),
    };
  }

  /**
   * Executes a full 5-agent coordinated patient care workflow end-to-end.
   */
  public async orchestratePatientCareWorkflow(input: {
    patientId: string;
    chiefComplaint: string;
    symptoms: string[];
    activeMedications: string[];
    allergies: string[];
    proposedMedication?: string;
    vitals?: SharedCareContext['vitals'];
    traceId?: string;
    parentRunId?: string;
  }): Promise<{
    workflowId: string;
    traceId: string;
    context: SharedCareContext;
    agentResponses: Record<AgentDomainRole, A2AAgentResponse>;
    consensus: ConsensusOutcome;
    humanApprovalRequired: boolean;
    approvalStatus: WorkflowApprovalStatus;
    totalLatencyMs: number;
    auditTrailCount: number;
  }> {
    const start = Date.now();
    const workflowId = `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const wfRun = safeStartRun({
      name: 'a2a:patient_care_workflow',
      runType: 'chain',
      traceId: input.traceId,
      parentRunId: input.parentRunId,
      tags: ['a2a', 'workflow', '5-agent'],
      inputs: {
        workflowId,
        chiefComplaint: input.chiefComplaint,
        symptoms: input.symptoms,
        activeMedications: input.activeMedications,
        allergies: input.allergies,
        proposedMedication: input.proposedMedication,
      },
      metadata: { workflowId },
    });
    // Always expose a non-empty trace id, even when observability is unavailable.
    const activeTraceId = wfRun?.traceId || input.traceId || makeFallbackTraceId('a2a-wf');
    const rootRunId = wfRun?.id;
    const ctx = this.createOrUpdateContext(workflowId, {
      patientId: input.patientId,
      chiefComplaint: input.chiefComplaint,
      symptoms: input.symptoms,
      activeMedications: input.activeMedications,
      allergies: input.allergies,
      vitals: input.vitals,
    });

    // 1. Triage Agent
    const triageRes = await this.sendSync({
      workflowId,
      traceId: activeTraceId,
      parentRunId: rootRunId,
      fromAgent: 'administrative_coordination',
      toAgent: 'triage',
      priority: 'critical',
      intent: 'assess_acuity_and_red_flags',
      payload: {
        patientId: input.patientId,
        chiefComplaint: input.chiefComplaint,
        symptoms: input.symptoms,
        vitals: input.vitals,
      },
    });

    // 2. Diagnosis Support Agent
    const dxPriority: MessagePriority = triageRes.status === 'escalated' ? 'critical' : 'high';
    const dxRes = await this.sendSync({
      workflowId,
      traceId: activeTraceId,
      parentRunId: rootRunId,
      fromAgent: 'triage',
      toAgent: 'diagnosis_support',
      priority: dxPriority,
      intent: 'synthesize_evidence_differential',
      payload: {
        chiefComplaint: input.chiefComplaint,
        symptoms: input.symptoms,
        triageAcuity: triageRes.result.acuityLevel,
      },
    });

    // 3. Treatment Planning Agent
    const txRes = await this.sendSync({
      workflowId,
      traceId: activeTraceId,
      parentRunId: rootRunId,
      fromAgent: 'diagnosis_support',
      toAgent: 'treatment_planning',
      priority: 'high',
      intent: 'draft_guideline_care_plan',
      payload: {
        proposedMedication: input.proposedMedication,
        ragCitations: dxRes.result.citations,
      },
    });

    // 4. Medication Reconciliation Agent
    const rxRes = await this.sendSync({
      workflowId,
      traceId: activeTraceId,
      parentRunId: rootRunId,
      fromAgent: 'treatment_planning',
      toAgent: 'medication_reconciliation',
      priority: 'high',
      intent: 'screen_interactions_and_allergies',
      payload: {
        activeMedications: input.activeMedications,
        allergies: input.allergies,
        proposedMedication: input.proposedMedication || txRes.result.recommendedAgent,
      },
    });

    // Conflict resolution if medication safety flagged an interaction/allergy
    const consensus = this.resolveConflict([
      {
        agent: 'treatment_planning',
        recommendation: String(txRes.result.planSummary || 'Proceed with standard guideline therapy'),
        clinicalRiskScore: rxRes.safetyFlags.length > 0 ? 8 : 2,
        rationale: 'Guideline-concordant therapy proposal',
      },
      {
        agent: 'medication_reconciliation',
        recommendation:
          rxRes.safetyFlags.length > 0
            ? `Hold/substitute proposed therapy due to: ${rxRes.safetyFlags.join('; ')}`
            : 'Medication reconciliation cleared with no major interactions',
        clinicalRiskScore: 1,
        safetyVeto: rxRes.safetyFlags.length > 0,
        rationale:
          rxRes.safetyFlags.length > 0
            ? 'Patient safety veto triggered on drug-drug or allergy conflict'
            : 'No contraindications detected',
      },
    ]);

    ctx.consensusDecisions.push({
      topic: 'Therapeutic & Medication Safety Plan',
      resolution: consensus.finalDecision,
      participatingAgents: ['treatment_planning', 'medication_reconciliation'],
      resolvedAt: new Date().toISOString(),
    });

    // 5. Administrative Coordination Agent
    const adminRes = await this.sendSync({
      workflowId,
      traceId: activeTraceId,
      parentRunId: rootRunId,
      fromAgent: 'medication_reconciliation',
      toAgent: 'administrative_coordination',
      priority: triageRes.status === 'escalated' ? 'critical' : 'normal',
      intent: 'coordinate_follow_up_and_handoff',
      payload: {
        acuityLevel: triageRes.result.acuityLevel,
        consensusDecision: consensus.finalDecision,
      },
    });

    const humanApprovalRequired = triageRes.status === 'escalated' || consensus.vetoTriggered;
    const approvalStatus: WorkflowApprovalStatus = humanApprovalRequired
      ? 'pending_physician_review'
      : 'auto_cleared';
    ctx.humanApprovalRequired = humanApprovalRequired;
    ctx.approvalStatus = approvalStatus;
    ctx.updatedAt = new Date().toISOString();

    const totalLatencyMs = Date.now() - start;
    const auditTrailCount = this.getAuditLogs(workflowId).length;

    safeEndRun(wfRun, {
      outputs: {
        workflowId,
        humanApprovalRequired,
        approvalStatus,
        consensusDecision: consensus.finalDecision,
        vetoTriggered: consensus.vetoTriggered,
        acuityLevel: triageRes.result.acuityLevel,
        citations: dxRes.result.citations || dxRes.result.guidelines || [],
      },
      metadata: { totalLatencyMs, auditTrailCount },
    });

    return {
      workflowId,
      traceId: activeTraceId,
      context: ctx,
      agentResponses: {
        triage: triageRes,
        diagnosis_support: dxRes,
        treatment_planning: txRes,
        medication_reconciliation: rxRes,
        administrative_coordination: adminRes,
      },
      consensus,
      humanApprovalRequired,
      approvalStatus,
      totalLatencyMs,
      auditTrailCount,
    };
  }

  /**
   * Records a licensed clinician's final review decision (approved, rejected, or modified)
   * for a sensitive A2A workflow and clears `humanApprovalRequired`.
   */
  public recordHumanApproval(params: {
    workflowId: string;
    reviewerId: string;
    reviewerName: string;
    decision: 'approved' | 'rejected' | 'modified';
    notes: string;
  }): {
    recorded: boolean;
    workflowId: string;
    decision: string;
    approvalStatus?: WorkflowApprovalStatus;
    humanApprovalRequired?: boolean;
    timestamp: string;
  } {
    const timestamp = new Date().toISOString();
    const ctx = this.sharedContexts.get(params.workflowId);
    if (ctx) {
      ctx.approvalStatus = params.decision;
      // All three physician review outcomes resolve the pending review gate so workflows do not stall.
      ctx.humanApprovalRequired = false;
      ctx.consensusDecisions.push({
        topic: `Physician Review (${params.decision.toUpperCase()})`,
        resolution: `${params.reviewerName} [${params.reviewerId}]: ${params.notes}`,
        participatingAgents: ['administrative_coordination'],
        resolvedAt: timestamp,
      });
      ctx.updatedAt = timestamp;
    }
    return {
      recorded: Boolean(ctx),
      workflowId: params.workflowId,
      decision: params.decision,
      approvalStatus: ctx?.approvalStatus,
      humanApprovalRequired: ctx?.humanApprovalRequired,
      timestamp,
    };
  }

  private registerDefaultHandlers(): void {
    this.handlers.set('triage', async (msg, ctx) => {
      const combined = `${ctx.chiefComplaint} ${ctx.symptoms.join(' ')}`.trim();
      const emergency = evaluateEmergency(combined);
      const bpSys = ctx.vitals?.bpSystolic ?? 120;
      const spo2 = ctx.vitals?.spo2 ?? 98;
      const isVitalCritical = bpSys >= 180 || spo2 < 92;
      const escalated = emergency.isEmergency || isVitalCritical;

      return {
        responderAgent: 'triage',
        status: escalated ? 'escalated' : 'completed',
        confidence: 0.96,
        safetyFlags: escalated ? ['RED_FLAG_TRIAGE_ESCALATION'] : [],
        result: {
          acuityLevel: escalated ? 'ESI-1/2 Immediate' : 'ESI-3/4 Standard',
          emergencyDetected: emergency.isEmergency,
          matchedKeywords: emergency.matchedKeywords,
          vitalsAlert: isVitalCritical,
        },
      };
    });

    this.handlers.set('diagnosis_support', async (_msg, ctx) => {
      const query = `${ctx.chiefComplaint} ${ctx.symptoms.join(' ')}`.trim() || 'hypertension diabetes';
      const rag = await medicalRagService.query(query, { topK: 2 });
      return {
        responderAgent: 'diagnosis_support',
        status: 'completed',
        confidence: rag.factCheck.groundednessScore,
        safetyFlags: [],
        result: {
          ragQueryId: rag.queryId,
          evidenceSummary: rag.answer.slice(0, 280),
          citations: rag.citations.map((c) => `${c.title} (${c.citationRef})`),
        },
      };
    });

    this.handlers.set('treatment_planning', async (msg, ctx) => {
      const proposed = String(msg.payload.proposedMedication || 'Standard guideline-directed therapy');
      return {
        responderAgent: 'treatment_planning',
        status: 'completed',
        confidence: 0.92,
        safetyFlags: [],
        result: {
          recommendedAgent: proposed,
          planSummary: `Initiate ${proposed} aligned with current clinical guidelines for ${ctx.chiefComplaint || 'presenting condition'}.`,
        },
      };
    });

    this.handlers.set('medication_reconciliation', async (msg, ctx) => {
      const active = ctx.activeMedications.map((m) => m.toLowerCase());
      const allergies = ctx.allergies.map((a) => a.toLowerCase());
      const proposed = String(msg.payload.proposedMedication || '').toLowerCase();
      const flags: string[] = [];

      // High-alert DDI checks
      if (
        (active.some((m) => m.includes('warfarin')) && /ibuprofen|naproxen|diclofenac|nsaid/.test(proposed)) ||
        (proposed.includes('warfarin') && active.some((m) => /ibuprofen|naproxen|diclofenac|nsaid/.test(m)))
      ) {
        flags.push('CRITICAL DDI: Warfarin + NSAID increases severe bleeding risk');
      }

      if (
        active.some((m) => m.includes('lisinopril') || m.includes('losartan')) &&
        proposed.includes('spironolactone')
      ) {
        flags.push('HIGH ALERT: ACEi/ARB + Spironolactone hyperkalemia risk');
      }

      for (const allergy of allergies) {
        if (allergy && proposed.includes(allergy)) {
          flags.push(`ALLERGY CONTRAINDICATION: Patient allergic to ${allergy}`);
        }
      }

      return {
        responderAgent: 'medication_reconciliation',
        status: flags.length > 0 ? 'conflict_flagged' : 'completed',
        confidence: 0.98,
        safetyFlags: flags,
        result: {
          screenedActiveCount: active.length,
          proposedMedication: proposed || 'none',
          interactionsFound: flags.length,
        },
      };
    });

    this.handlers.set('administrative_coordination', async (msg) => {
      const acuity = String(msg.payload.acuityLevel || 'ESI-3/4 Standard');
      const isUrgent = acuity.includes('Immediate');
      return {
        responderAgent: 'administrative_coordination',
        status: 'completed',
        confidence: 0.97,
        safetyFlags: [],
        result: {
          routingDestination: isUrgent ? 'Emergency Department / Immediate Physician Review' : 'Outpatient Specialty Queue',
          followUpWindowHours: isUrgent ? 1 : 72,
          fhirHandoffReady: true,
        },
      };
    });
  }
}

export const a2aFramework = new A2ACommunicationFramework();

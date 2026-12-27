# Olmera Healthcare — LangSmith, Multi-Agent (A2A) & MCP Integration Guide

This guide documents the unified architecture, configuration, security controls, integration workflows, and operational runbook for Olmera Healthcare's observability, multi-agent orchestration, and Model Context Protocol (MCP) stack.

---

## 1. Architecture Overview

```mermaid
flowchart TD
  Client["Doctor / Patient Portal"] --> Orch["runIntegratedClinicalWorkflow()"]
  Orch --> LS["LangSmithObservabilityService<br/>(Tracing, Prompts, Evals, PHI Redaction)"]
  Orch --> MCP["MCPHealthcareBridge<br/>(JSON-RPC 2.0, 16 Clinical Tools, SHA-256 Context)"]
  Orch --> A2A["A2ACommunicationFramework<br/>(5 Specialized Agents + Consensus)"]
  A2A --> Triage["Triage Agent"]
  A2A --> Dx["Diagnosis Support Agent (RAG)"]
  A2A --> Tx["Treatment Planning Agent"]
  A2A --> Rx["Medication Reconciliation Agent"]
  A2A --> Admin["Administrative Coordination Agent"]
  Dx --> Router["SmartLLMRouter (/api/llm)"]
  Router --> LS
  MCP --> LS
  A2A --> LS
  LS --> API["/api/observability (Vercel Serverless)"]
  LS -. "Non-blocking REST export (when enabled)" .-> Cloud["LangSmith Cloud (api.smith.langchain.com)"]
```

### Key Modules
| Module | Path | Responsibility |
| --- | --- | --- |
| LangSmith Engine | `src/services/ai/observability/langsmithService.ts` | Hierarchical tracing (`traceId` / `parentRunId`), PHI/secret scrubbing, non-blocking LangSmith REST export, versioned prompt registry, 5 automated evaluators, p50/p95/p99 metrics, and debugging snapshots |
| Unified Orchestrator | `src/services/ai/observability/orchestratedPlatform.ts` | Runs prompt rendering → MCP context save → MCP tool calls → 5-agent A2A workflow → automated evaluation under one root `traceId` |
| Multi-Agent Framework | `src/services/ai/a2a/a2aFramework.ts` | 5 clinical/operational agents, encrypted inter-agent broker, priority queue, shared context, conflict resolution, chained SHA-256 audit log, and automatic LangSmith spans |
| MCP Bridge | `src/services/ai/mcp/mcpIntegration.ts` | JSON-RPC 2.0 server (`initialize`, `tools/list`, `tools/call`, `context/save`, `context/load`), 16 healthcare tools, HL7v2 translation, SHA-256 context versioning, and automatic LangSmith `tool` spans |
| LLM Router | `src/services/ai/routing/routerEngine.ts` | Multi-model routing, sliding-window rate limits, circuit breakers, cost tracking, failover, and automatic LangSmith `llm` spans |
| Serverless Endpoint | `api/observability.ts` | Authenticated, CSRF-protected, rate-limited API exposing `health`, `metrics`, `traces`, `prompts`, `evaluate`, and `ingest` |

---

## 2. Configuration Reference

Add the following **server-side only** variables to `.env` (local) or Vercel Project Settings → Environment Variables. **Never** prefix `LANGSMITH_API_KEY` with `VITE_`.

```env
LANGSMITH_TRACING=true
LANGSMITH_API_KEY=lsv2_pt_your_langsmith_api_key_here
LANGSMITH_PROJECT=olmera-healthcare
LANGSMITH_ENDPOINT=https://api.smith.langchain.com
```

| Variable | Default | Notes |
| --- | --- | --- |
| `LANGSMITH_TRACING` | `false` | Set to `true` to enable REST export to LangSmith Cloud. Local ring-buffer tracing works even when `false`. |
| `LANGSMITH_API_KEY` | *(empty)* | Required only when `LANGSMITH_TRACING=true`. |
| `LANGSMITH_PROJECT` | `olmera-healthcare` | Target LangSmith project/session name. |
| `LANGSMITH_ENDPOINT` | `https://api.smith.langchain.com` | Override for self-hosted or EU LangSmith deployments. |

---

## 3. Integration Guide

### 3.1 Running the Full Integrated Clinical Workflow
```ts
import { runIntegratedClinicalWorkflow } from '@/services/ai/observability/orchestratedPlatform';

const result = await runIntegratedClinicalWorkflow({
  patientId: 'PRA482913',
  hospitalId: 'hosp-1',
  chiefComplaint: 'Severe chest pain radiating to left arm',
  symptoms: ['chest pain', 'shortness of breath', 'diaphoresis'],
  activeMedications: ['Aspirin 81mg', 'Metformin 500mg'],
  allergies: ['Penicillin'],
  proposedMedication: 'Amoxicillin 500mg',
  vitals: { bpSystolic: 162, bpDiastolic: 98, heartRate: 112, spo2: 92 },
});

console.log(result.traceId, result.approvalStatus, result.evaluation);
```

### 3.2 Managing Versioned Prompts
```ts
import { langsmithService } from '@/services/ai/observability/langsmithService';

// Register a draft v1.1.0 prompt
langsmithService.registerPrompt({
  name: 'olmera.agent.triage',
  version: '1.1.0',
  template: 'Triage urgency for {{chiefComplaint}} with vitals {{vitals}}.',
  status: 'draft',
});

// Promote after evaluation passes
langsmithService.promotePromptVersion('olmera.agent.triage', '1.1.0');

// Roll back if needed
langsmithService.promotePromptVersion('olmera.agent.triage', '1.0.0');
```

### 3.3 Running Automated Dataset Evaluations
```ts
const summary = await langsmithService.runDatasetEvaluation(
  'cardiac-triage-v1',
  [
    {
      caseId: 'chest-pain-allergy',
      inputs: { chiefComplaint: 'Chest pain', allergies: ['Penicillin'] },
      expectedKeys: ['consensusDecision', 'approvalStatus'],
      requireCitations: true,
      requireSafetyReview: true,
      slaLatencyMs: 2000,
    },
  ],
  async (inputs) => {
    const res = await runIntegratedClinicalWorkflow({
      patientId: 'EVAL-001',
      hospitalId: 'hosp-eval',
      chiefComplaint: String(inputs.chiefComplaint),
      symptoms: ['chest pain'],
      activeMedications: [],
      allergies: ['Penicillin'],
    });
    return res as unknown as Record<string, unknown>;
  }
);
```

### 3.4 Calling MCP Tools Directly with Trace Correlation
```ts
import { mcpBridge } from '@/services/ai/mcp/mcpIntegration';

const res = await mcpBridge.handleRequest({
  jsonrpc: '2.0',
  id: 'req-1',
  method: 'tools/call',
  params: {
    name: 'emergency_triage_scorer',
    arguments: { symptomsText: 'Sudden crushing chest pain and sweating' },
    _meta: { traceId: rootTraceId, parentRunId: rootRunId },
  },
});
```

---

## 4. Security & Privacy Controls

- **PHI / Secret Scrubbing:** `scrubPhiForTelemetry()` automatically redacts emails, phone numbers, Aadhaar-like 12-digit IDs, payment card numbers, `sk-` / `nvapi-` / `AIza` / `lsv2_` / `Bearer` secrets, and sensitive field names (`password`, `token`, `secret`, `apiKey`, `passphrase`, `cvv`, `ssn`, `aadhaar`, `pan`) **before** storing locally or exporting to LangSmith.
- **No Client-Side API Keys:** `LANGSMITH_API_KEY` is read exclusively from `process.env` on the server.
- **Zero-Impact Failure Mode:** LangSmith HTTP exports are fire-and-forget with a 10-second `AbortSignal.timeout`. Observability outages never block or fail patient care workflows.
- **Bounded Memory:** In-memory ring buffer caps stored runs and evaluations at `500` records to prevent memory growth under sustained load.
- **Endpoint Protection:** `/api/observability` enforces explicit CORS allowlist, double-submit CSRF tokens on `POST`, Firebase Admin JWT verification (when configured), and persistent rate limiting.
- **Human-in-the-Loop Safety:** High-acuity triage escalations and medication-allergy veto conflicts always set `humanApprovalRequired: true` and `approvalStatus: 'pending_physician_review'`.

---

## 5. Operational Runbook

### Health Check
```bash
curl -H "Authorization: Bearer <ID_TOKEN>" \
  "https://www.olmerahealthcare.com/api/observability?action=health"
```

### Inspecting Slow or Failed Traces
1. Query recent traces and failed runs:
   `GET /api/observability?action=traces&limit=25`
2. Drill into a specific trace tree:
   `GET /api/observability?action=traces&traceId=<TRACE_ID>`
3. Inspect `metrics.latencyMs.p95` and `metrics.byRunType`:
   - **Alert threshold — Error rate:** > 1% over 5 minutes → inspect `failedRuns` and check upstream `/api/llm` provider health / circuit breakers.
   - **Alert threshold — p95 latency:** > 2,000 ms for `chain`, > 500 ms for `agent` → verify `LANGSMITH_EXPORT` timeout stats and RAG/Qdrant latency.
   - **Alert threshold — Export failures:** `exportStats.failed > 0` rising → verify `LANGSMITH_API_KEY` validity and LangSmith Cloud status. Note clinical workflows remain unaffected.
   - **Alert threshold — PII leak evaluator score < 1.0:** Immediately freeze prompt promotion and audit the offending run's input/output sanitizer path.

### Prompt Rollback Procedure
1. Identify the last known-good version via `GET /api/observability?action=prompts`.
2. Call `langsmithService.promotePromptVersion('<promptName>', '<previousVersion>')` (or redeploy prior prompt version config).
3. Re-run the evaluation dataset against the restored prompt to confirm `passRate === 1.0`.

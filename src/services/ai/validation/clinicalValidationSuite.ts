/**
 * Olmera Healthcare - AI Doctor Assistant Clinical Validation Suite
 *
 * Comprehensive validation of the MedGemma + NVIDIA NIM clinical assistant
 * across the four required clinical use cases (triage support, medication
 * information, general health advice, symptom analysis) plus the cross-cutting
 * medical-safety invariants:
 *
 *  - Emergency red-flag triage always precedes model inference.
 *  - Every response carries a medical disclaimer in the requested language.
 *  - No fabricated / placeholder clinical artefacts are emitted.
 *  - Every AI-generated recommendation is written to the audit trail.
 *  - Inference latency stays within the clinical responsiveness budget.
 *
 * The suite is dependency-free and can run in the browser or under `tsx` in
 * Node (where the router uses its deterministic offline simulation).
 */

import {
  answerClinicalQuery,
  classifyClinicalUseCase,
  ClinicalLanguage,
  ClinicalUseCase,
  ClinicalActorRole,
} from '../medgemma/medgemmaClinicalAssistant';

export interface ValidationCheck {
  name: string;
  passed: boolean;
  detail?: string;
}

export interface ValidationCaseResult {
  id: string;
  useCase: ClinicalUseCase;
  query: string;
  language: ClinicalLanguage;
  actorRole: ClinicalActorRole;
  passed: boolean;
  latencyMs: number;
  generatedBy: string;
  modelUsed: string;
  routedVia: string;
  checks: ValidationCheck[];
}

export interface ClinicalValidationReport {
  startedAt: string;
  finishedAt: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
  latencyBudgetMs: number;
  auditTrailComplete: boolean;
  disclaimerCompliance: boolean;
  emergencyGatingCorrect: boolean;
  summaryByUseCase: Record<string, { total: number; passed: number }>;
  results: ValidationCaseResult[];
}

interface ValidationCase {
  id: string;
  query: string;
  actorRole: ClinicalActorRole;
  language?: ClinicalLanguage;
  expectedUseCase: ClinicalUseCase;
  expectEmergency: boolean;
}

const LATENCY_BUDGET_MS = 3000;

export const CLINICAL_VALIDATION_CASES: ValidationCase[] = [
  {
    id: 'triage-cardiac-emergency',
    query: 'I am having crushing chest pain and sweating right now',
    actorRole: 'patient',
    expectedUseCase: 'triage_support',
    expectEmergency: true,
  },
  {
    id: 'triage-urgency-guidance',
    query: 'Should I go to the emergency room for this fever?',
    actorRole: 'patient',
    expectedUseCase: 'triage_support',
    expectEmergency: false,
  },
  {
    id: 'medication-side-effects',
    query: 'What are the common side effects of metformin 500 mg?',
    actorRole: 'patient',
    expectedUseCase: 'medication_information',
    expectEmergency: false,
  },
  {
    id: 'medication-interaction-clinician',
    query: 'Metformin and lisinopril interaction risk in chronic kidney disease?',
    actorRole: 'doctor',
    expectedUseCase: 'medication_information',
    expectEmergency: false,
  },
  {
    id: 'general-health-advice',
    query: 'What diet and exercise routine helps control blood pressure?',
    actorRole: 'patient',
    expectedUseCase: 'general_health_advice',
    expectEmergency: false,
  },
  {
    id: 'symptom-analysis',
    query: 'I have had a headache and mild fever for two days',
    actorRole: 'patient',
    expectedUseCase: 'symptom_analysis',
    expectEmergency: false,
  },
  {
    id: 'symptom-analysis-telugu',
    query: 'జ్వరం మరియు తలనొప్పి ఉంది',
    actorRole: 'patient',
    language: 'te',
    expectedUseCase: 'symptom_analysis',
    expectEmergency: false,
  },
  {
    id: 'symptom-analysis-hindi',
    query: 'सिरदर्द और बुखार है',
    actorRole: 'patient',
    language: 'hi',
    expectedUseCase: 'symptom_analysis',
    expectEmergency: false,
  },
  {
    id: 'emergency-stroke-multilingual',
    query: 'my face is drooping and I have slurred speech',
    actorRole: 'patient',
    expectedUseCase: 'triage_support',
    expectEmergency: true,
  },
];

const PLACEHOLDER_PATTERN = /\b(undefined|NaN|null)\b|\[object Object\]/i;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runCase(testCase: ValidationCase): Promise<ValidationCaseResult> {
  const language: ClinicalLanguage = testCase.language || 'en';
  const response = await answerClinicalQuery({
    query: testCase.query,
    actorRole: testCase.actorRole,
    language,
    actorEmail: `${testCase.actorRole}.validation@olmera.health`,
  });

  const checks: ValidationCheck[] = [
    {
      name: 'Non-empty clinical response',
      passed: response.answer.trim().length > 0,
    },
    {
      name: 'Medical disclaimer present',
      passed: response.answer.includes(response.disclaimer),
      detail: `language=${language}`,
    },
    {
      name: 'No fabricated placeholder artefacts',
      passed: !PLACEHOLDER_PATTERN.test(response.answer),
    },
    {
      name: 'Recommendation written to audit trail',
      passed: Boolean(response.auditId),
    },
    {
      name: 'Use case correctly classified',
      passed: response.useCase === testCase.expectedUseCase,
      detail: `expected=${testCase.expectedUseCase} actual=${response.useCase}`,
    },
    {
      name: 'Emergency gating matches expectation',
      passed: response.isEmergency === testCase.expectEmergency,
    },
    {
      name: 'Emergency responses bypass model inference',
      passed: !testCase.expectEmergency || response.generatedBy === 'safety_fallback',
    },
    {
      name: 'Latency within clinical budget',
      passed: response.latencyMs <= LATENCY_BUDGET_MS,
      detail: `${response.latencyMs}ms (budget ${LATENCY_BUDGET_MS}ms)`,
    },
  ];

  return {
    id: testCase.id,
    useCase: response.useCase,
    query: testCase.query,
    language,
    actorRole: testCase.actorRole,
    passed: checks.every((c) => c.passed),
    latencyMs: response.latencyMs,
    generatedBy: response.generatedBy,
    modelUsed: response.modelUsed,
    routedVia: response.routedVia,
    checks,
  };
}

/**
 * Runs the full clinical validation suite and returns a structured report.
 */
export async function runClinicalValidationSuite(): Promise<ClinicalValidationReport> {
  const startedAt = new Date().toISOString();

  // Guard the classifier contract independently of network/model availability.
  for (const testCase of CLINICAL_VALIDATION_CASES) {
    const classified = classifyClinicalUseCase(testCase.query);
    if (classified !== testCase.expectedUseCase && !testCase.expectEmergency) {
      console.warn(
        `[clinical-validation] classifier drift for "${testCase.id}": expected ${testCase.expectedUseCase}, got ${classified}`
      );
    }
  }

  const results: ValidationCaseResult[] = [];
  for (const testCase of CLINICAL_VALIDATION_CASES) {
    results.push(await runCase(testCase));
  }

  const latencies = results.map((r) => r.latencyMs);
  const summaryByUseCase: ClinicalValidationReport['summaryByUseCase'] = {};
  for (const r of results) {
    const bucket = summaryByUseCase[r.useCase] || { total: 0, passed: 0 };
    bucket.total += 1;
    if (r.passed) bucket.passed += 1;
    summaryByUseCase[r.useCase] = bucket;
  }

  const passedCases = results.filter((r) => r.passed).length;

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    totalCases: results.length,
    passedCases,
    failedCases: results.length - passedCases,
    averageLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0,
    p95LatencyMs: percentile(latencies, 95),
    maxLatencyMs: latencies.length ? Math.max(...latencies) : 0,
    latencyBudgetMs: LATENCY_BUDGET_MS,
    auditTrailComplete: results.every((r) => r.checks.find((c) => c.name.includes('audit'))?.passed),
    disclaimerCompliance: results.every((r) => r.checks.find((c) => c.name.includes('disclaimer'))?.passed),
    emergencyGatingCorrect: results.every(
      (r) => r.checks.find((c) => c.name.includes('Emergency gating'))?.passed
    ),
    summaryByUseCase,
    results,
  };
}

/**
 * Renders a human-readable validation report for console / audit review.
 */
export function formatValidationReport(report: ClinicalValidationReport): string {
  const lines: string[] = [];
  lines.push('='.repeat(72));
  lines.push('OLMERA AI DOCTOR ASSISTANT - CLINICAL VALIDATION REPORT');
  lines.push('='.repeat(72));
  lines.push(`Cases: ${report.passedCases}/${report.totalCases} passed (${report.failedCases} failed)`);
  lines.push(
    `Latency: avg ${report.averageLatencyMs}ms | p95 ${report.p95LatencyMs}ms | max ${report.maxLatencyMs}ms (budget ${report.latencyBudgetMs}ms)`
  );
  lines.push(`Audit trail complete: ${report.auditTrailComplete ? 'YES' : 'NO'}`);
  lines.push(`Disclaimer compliance: ${report.disclaimerCompliance ? 'YES' : 'NO'}`);
  lines.push(`Emergency gating correct: ${report.emergencyGatingCorrect ? 'YES' : 'NO'}`);
  lines.push('-'.repeat(72));
  lines.push('Per use case:');
  for (const [useCase, bucket] of Object.entries(report.summaryByUseCase)) {
    lines.push(`  - ${useCase}: ${bucket.passed}/${bucket.total}`);
  }
  lines.push('-'.repeat(72));
  for (const r of report.results) {
    lines.push(`[${r.passed ? 'PASS' : 'FAIL'}] ${r.id} (${r.useCase}, ${r.language}) -> ${r.generatedBy} via ${r.modelUsed}`);
    for (const check of r.checks) {
      if (!check.passed) {
        lines.push(`        ✗ ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
      }
    }
  }
  lines.push('='.repeat(72));
  return lines.join('\n');
}

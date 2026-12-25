/**
 * Olmera Healthcare - AI Doctor Assistant Test Runner
 *
 * Usage: npm run test:ai
 *
 * Executes the clinical validation suite for the MedGemma (NVIDIA NIM) AI
 * Doctor Assistant and exits non-zero if any safety, accuracy, latency or
 * compliance check fails. In Node the router uses its deterministic offline
 * simulation, so the suite validates orchestration and medical-safety
 * invariants without requiring live provider credentials.
 */

import {
  runClinicalValidationSuite,
  formatValidationReport,
} from '../services/ai/validation/clinicalValidationSuite';

async function main() {
  const report = await runClinicalValidationSuite();
  const rendered = formatValidationReport(report);
  console.log(rendered);

  if (report.failedCases > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[test:ai] Validation suite crashed:', err);
  process.exitCode = 1;
});

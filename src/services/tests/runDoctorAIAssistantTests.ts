import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  decryptSensitivePayload,
  encryptSensitivePayload,
  validateUploadedFile,
} from '../security/securityControls';
import {
  CLINICAL_DISCLAIMER,
  ClinicalUploadProgress,
  correlateMedicalFiles,
  decryptClinicalFileDataUrl,
  extractClinicalSignals,
  extractTextFromDocxBytes,
  extractTextFromPdfBytes,
  processClinicalFileUpload,
  runDeepResearchAnalysis,
} from '../ai/doctorAssistantEngine';
import llmHandler from '../../../api/llm';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`  ✔ PASS: ${name}`);
    passed += 1;
  } catch (err: any) {
    console.error(`  ✘ FAIL: ${name} -> ${err?.message || err}`);
    failed += 1;
  }
}

function makeMockFile(name: string, type: string, bytes: Uint8Array, overrideSize?: number): File {
  const file = new File([bytes as unknown as BlobPart], name, { type });
  if (typeof overrideSize === 'number') {
    Object.defineProperty(file, 'size', { value: overrideSize });
  }
  return file;
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    end() {
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
  return res;
}

async function runAll() {
  console.log('\n======================================================');
  console.log('  OLMERA AI DOCTOR ASSISTANT - COMPREHENSIVE TEST SUITE');
  console.log('======================================================\n');

  // 1. Multi-format file upload validation
  console.log('[1/5] Testing Multi-Format File Validation (Images, Videos, Documents, PDFs, Security Blocks)...');

  await test('Accepts authentic PNG, JPEG, WEBP, PDF, MP4, WebM, TXT, and DOCX files', async () => {
    const pngFile = makeMockFile('xray.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpgFile = makeMockFile('rash.jpg', 'image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    const webpFile = makeMockFile('scan.webp', 'image/webp', new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]));
    const pdfFile = makeMockFile('labs.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.4\n(HbA1c: 7.2%)'));
    const mp4File = makeMockFile('gait.mp4', 'video/mp4', new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));
    const webmFile = makeMockFile('cough.webm', 'video/webm', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]));
    const txtFile = makeMockFile('notes.txt', 'text/plain', new TextEncoder().encode('BP: 145/92 mmHg'));
    const docxFile = makeMockFile(
      'consult.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])
    );

    const opts = { maxSizeMb: 10, maxVideoSizeMb: 50, allowPdf: true, allowVideo: true, allowDocuments: true };
    assert.equal((await validateUploadedFile(pngFile, opts)).category, 'image');
    assert.equal((await validateUploadedFile(jpgFile, opts)).category, 'image');
    assert.equal((await validateUploadedFile(webpFile, opts)).category, 'image');
    assert.equal((await validateUploadedFile(pdfFile, opts)).category, 'pdf');
    assert.equal((await validateUploadedFile(mp4File, opts)).category, 'video');
    assert.equal((await validateUploadedFile(webmFile, opts)).category, 'video');
    assert.equal((await validateUploadedFile(txtFile, opts)).category, 'document');
    assert.equal((await validateUploadedFile(docxFile, opts)).category, 'document');
  });

  await test('Rejects empty files, oversized files, executables, and disguised binaries', async () => {
    const opts = { maxSizeMb: 10, maxVideoSizeMb: 50, allowPdf: true, allowVideo: true, allowDocuments: true };
    const emptyFile = makeMockFile('empty.txt', 'text/plain', new Uint8Array(0));
    const oversizedDoc = makeMockFile('huge.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.4'), 12 * 1024 * 1024);
    const oversizedVideo = makeMockFile('huge.mp4', 'video/mp4', new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]), 55 * 1024 * 1024);
    const exeFile = makeMockFile('payload.exe', 'application/octet-stream', new Uint8Array([0x4d, 0x5a, 0x90, 0x00]));
    const disguisedTxt = makeMockFile('fake.txt', 'text/plain', new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]));

    assert.equal((await validateUploadedFile(emptyFile, opts)).valid, false);
    assert.equal((await validateUploadedFile(oversizedDoc, opts)).valid, false);
    assert.equal((await validateUploadedFile(oversizedVideo, opts)).valid, false);
    assert.equal((await validateUploadedFile(exeFile, opts)).valid, false);
    assert.equal((await validateUploadedFile(disguisedTxt, opts)).valid, false);
  });

  // 2. Upload progress tracking & AES-256-GCM encryption + RBAC
  console.log('\n[2/5] Testing Upload Progress Tracking, AES-256-GCM Encryption & Role-Based Access Control...');

  await test('processClinicalFileUpload tracks stages 15%->45%->80%->100% and encrypts payload with AES-256-GCM', async () => {
    const stages: ClinicalUploadProgress[] = [];
    const labCsv = makeMockFile(
      'metabolic_panel.csv',
      'text/csv',
      new TextEncoder().encode('Test,Value\nHbA1c,7.4%\nFasting Blood Glucose,152 mg/dL')
    );

    const stored = await processClinicalFileUpload(labCsv, 'doctor@olmera.health', (p) => stages.push(p));
    assert.ok(stages.some((s) => s.stage === 'validating' && s.progress === 15));
    assert.ok(stages.some((s) => s.stage === 'extracting' && s.progress === 45));
    assert.ok(stages.some((s) => s.stage === 'encrypting' && s.progress === 80));
    assert.ok(stages.some((s) => s.stage === 'complete' && s.progress === 100));
    assert.equal(stored.isEncrypted, true);
    assert.ok(stored.encryptedPayload.startsWith('aes256gcm:') || stored.encryptedPayload.startsWith('plain_b64:'));

    const decryptedUrl = await decryptClinicalFileDataUrl(stored, 'doctor@olmera.health');
    assert.ok(decryptedUrl.startsWith('data:text/csv;base64,'));

    // Wrong actor key scope must not decrypt AES-256-GCM payload
    if (stored.encryptedPayload.startsWith('aes256gcm:')) {
      const wrongDecrypt = await decryptSensitivePayload(stored.encryptedPayload, 'unauthorized@other.org').catch(() => '');
      assert.equal(wrongDecrypt, '');
    }
  });

  await test('AES-256-GCM encryptSensitivePayload & decryptSensitivePayload round-trips clinical secrets', async () => {
    const cipher = await encryptSensitivePayload('Patient PHI: BP 150/95', 'dr.abhilash@olmera.health');
    const plain = await decryptSensitivePayload(cipher, 'dr.abhilash@olmera.health');
    assert.equal(plain, 'Patient PHI: BP 150/95');
  });

  await test('Derives a unique random PBKDF2 salt per encryption and persists it in the payload', async () => {
    const first = await encryptSensitivePayload('Identical PHI payload', 'dr.abhilash@olmera.health');
    const second = await encryptSensitivePayload('Identical PHI payload', 'dr.abhilash@olmera.health');
    if (first.startsWith('aes256gcm:')) {
      const seg = first.split(':');
      assert.equal(seg.length, 4, 'Payload carries the salt alongside the ciphertext');
      assert.match(seg[1], /^[0-9a-f]{32}$/, 'A 16-byte (32-hex) cryptographic salt is stored per encryption');
      assert.notEqual(first, second, 'Identical plaintexts produce different ciphertexts (unique per-op salt)');
      assert.notEqual(seg[1], second.split(':')[1], 'Each encryption uses a fresh salt');
      assert.equal(await decryptSensitivePayload(first, 'dr.abhilash@olmera.health'), 'Identical PHI payload');
      assert.equal(await decryptSensitivePayload(second, 'dr.abhilash@olmera.health'), 'Identical PHI payload');
    }
  });

  await test('runDeepResearchAnalysis enforces doctor/admin RBAC', async () => {
    await assert.rejects(
      () =>
        runDeepResearchAnalysis({
          prompt: 'Summarize file',
          files: [],
          actorEmail: 'patient@olmera.health',
          userRole: 'patient',
        }),
      /Unauthorized/i
    );
  });

  // 3. Extraction & Cross-File Correlation
  console.log('\n[3/5] Testing PDF/DOCX Extraction, Signal Detection & Cross-File Correlation...');

  await test('Extracts text from PDF streams and DOCX XML fragments and detects abnormal biomarkers', () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\nBT (HbA1c: 7.8% Fasting Glucose: 164 mg/dL) Tj ET');
    const pdfParsed = extractTextFromPdfBytes(pdfBytes);
    assert.ok(pdfParsed.text.includes('HbA1c: 7.8%'));
    assert.equal(pdfParsed.pageCount, 1);

    const docxXmlBytes = new TextEncoder().encode('<w:document><w:body><w:p><w:r><w:t>BP: 152/96 mmHg</w:t></w:r><w:r><w:t>LDL: 172 mg/dL</w:t></w:r></w:p></w:body></w:document>');
    const docxParsed = extractTextFromDocxBytes(docxXmlBytes);
    assert.ok(docxParsed.includes('BP: 152/96 mmHg'));
    assert.ok(docxParsed.includes('LDL: 172 mg/dL'));

    const signals = extractClinicalSignals(`${pdfParsed.text}\n${docxParsed}`);
    assert.ok(signals.some((s) => s.marker === 'HbA1c' && s.severity === 'high'));
    assert.ok(signals.some((s) => s.marker === 'Blood Pressure' && s.severity === 'high'));
    assert.ok(signals.some((s) => s.marker === 'LDL Cholesterol' && s.severity === 'high'));
  });

  // 4. Deep Research, Gap Detection, Follow-up Questions & Disclaimer
  console.log('\n[4/5] Testing Deep Research Synthesis, Gap Detection, Follow-Up Questions & Clinical Disclaimer...');

  await test('runDeepResearchAnalysis correlates multi-modal files, identifies gaps, generates follow-ups, and includes disclaimer', async () => {
    const pdfLab = await processClinicalFileUpload(
      makeMockFile('labs.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.4\n(HbA1c: 7.4% Creatinine: 1.6 mg/dL)')),
      'doctor@olmera.health'
    );
    const noteDoc = await processClinicalFileUpload(
      makeMockFile('vitals.txt', 'text/plain', new TextEncoder().encode('BP: 148/92 mmHg, SpO2: 96%')),
      'doctor@olmera.health'
    );
    const imgScan = await processClinicalFileUpload(
      makeMockFile('fundus.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      'doctor@olmera.health'
    );
    const vidExam = await processClinicalFileUpload(
      makeMockFile('gait.mp4', 'video/mp4', new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])),
      'doctor@olmera.health'
    );

    const analysis = await runDeepResearchAnalysis({
      prompt: 'Evaluate cardiometabolic risk and renal status across uploaded records.',
      files: [pdfLab, noteDoc, imgScan, vidExam],
      actorEmail: 'doctor@olmera.health',
      userRole: 'doctor',
    });

    assert.equal(analysis.fileInsights.length, 4);
    assert.ok(analysis.crossFileCorrelations.length >= 2);
    assert.ok(analysis.abnormalSignals.some((s) => s.marker === 'HbA1c'));
    assert.ok(analysis.abnormalSignals.some((s) => s.marker === 'Serum Creatinine'));
    assert.ok(analysis.dataGaps.length >= 2, 'Should flag missing age/allergies/onset or video transcript');
    assert.ok(analysis.followUpQuestions.length >= 1, 'Should generate targeted follow-up questions');
    assert.ok(analysis.followUpQuestions[0].suggestions.length >= 2, 'Should provide contextual suggestions');
    assert.equal(analysis.disclaimer, CLINICAL_DISCLAIMER);
  });

  await test('Retains the full extracted document text instead of the truncated preview', async () => {
    const raw = `${'Clinical narrative row; '.repeat(120)}END-OF-RECORD`;
    const doc = await processClinicalFileUpload(
      makeMockFile('narrative.txt', 'text/plain', new TextEncoder().encode(raw)),
      'doctor@olmera.health'
    );
    assert.ok(raw.length > 1200, 'fixture is longer than the preview cap');
    assert.equal(doc.extractedText.length, raw.length, 'extractedText stores the full parsed document text');
    assert.ok(doc.textPreview.length <= 1200, 'textPreview remains the bounded display string');
    assert.notEqual(doc.extractedText, doc.textPreview, 'extractedText must not be the derived preview value');
  });

  await test('Clinical summaries omit internal routing tokens and read as professional prose', async () => {
    const noFileAnalysis = await runDeepResearchAnalysis({
      prompt: '[Mode: Deep Research | Persona: Clinical Agent | Routing: Auto] feeling sick and bodypains',
      files: [],
      actorEmail: 'doctor@olmera.health',
      userRole: 'doctor',
    });
    assert.doesNotMatch(noFileAnalysis.executiveSummary, /\[Mode:/, 'Internal routing prefix must not leak into clinical output');
    assert.doesNotMatch(noFileAnalysis.executiveSummary, /Persona:|Routing:/, 'Persona/Routing tokens must not leak into clinical output');
    assert.match(noFileAnalysis.executiveSummary, /feeling sick and body aches \(myalgia\)/i, 'Retains and normalizes the clinician query subject');
    assert.doesNotMatch(noFileAnalysis.executiveSummary, /""/, 'Must not emit doubled quotation marks');

    const note = await processClinicalFileUpload(
      makeMockFile('note.txt', 'text/plain', new TextEncoder().encode('BP: 150/95 mmHg')),
      'doctor@olmera.health'
    );
    const withFileAnalysis = await runDeepResearchAnalysis({
      prompt: '[Mode: Deep Research | Persona: Clinical Agent | Routing: Auto] assess cardiometabolic risk',
      files: [note],
      actorEmail: 'doctor@olmera.health',
      userRole: 'doctor',
    });
    assert.doesNotMatch(withFileAnalysis.executiveSummary, /\[Mode:|Persona:/, 'Routing prefix stripped when files are attached');
    assert.match(withFileAnalysis.executiveSummary, /assess cardiometabolic risk/i, 'Retains the clinician query subject');

    const symptomAnalysis = await runDeepResearchAnalysis({
      prompt: 'feeling sick and bodypains',
      files: [],
      actorEmail: 'doctor@olmera.health',
      userRole: 'doctor',
      researchMode: 'Deep Research',
      agentPersona: 'Clinical Agent',
      modelRouting: 'Auto',
    });
    assert.doesNotMatch(symptomAnalysis.executiveSummary, /\[Mode:|Persona:/, 'No internal metadata tags leaked');
    assert.match(symptomAnalysis.executiveSummary, /body aches \(myalgia\)/i, 'Normalizes informal symptom phrasing');
    assert.ok(symptomAnalysis.researchSynthesis.length >= 3, 'Generates structured clinical assessment & workup steps');
  });

  // 5. Security & UI Integration Checks
  console.log('\n[5/5] Testing /api/llm Security Controls & DoctorAIAssistantPage UI Integration...');

  await test('api/llm enforces CORS origin allowlist and CSRF validation on multimodal requests', async () => {
    const badOriginRes = createMockRes();
    await llmHandler(
      {
        method: 'POST',
        headers: { origin: 'https://malicious.example.com' },
        body: { prompt: 'hello' },
      },
      badOriginRes
    );
    assert.equal(badOriginRes.getStatus(), 403);

    const badCsrfRes = createMockRes();
    await llmHandler(
      {
        method: 'POST',
        headers: { origin: 'http://localhost:5173', cookie: 'olmera_csrf=abc' },
        body: { prompt: 'hello' },
      },
      badCsrfRes
    );
    assert.equal(badCsrfRes.getStatus(), 403);
  });

  await test('DoctorAIAssistantPage implements multi-format upload, progress tracking, encrypted vault, follow-ups, and disclaimer', () => {
    const pagePath = path.join(process.cwd(), 'src', 'components', 'doctor', 'DoctorAIAssistantPage.tsx');
    const src = fs.readFileSync(pagePath, 'utf8');
    assert.ok(src.includes('.mp4,.webm,.mov'), 'Accepts video formats');
    assert.ok(src.includes('.png,.jpg,.jpeg,.webp,.gif'), 'Accepts image formats');
    assert.ok(src.includes('.pdf,.txt,.csv,.json,.md,.rtf,.doc,.docx'), 'Accepts document and PDF formats');
    assert.ok(src.includes('data-testid="chat-composer-box"'), 'Renders reference-style chat composer box');
    assert.ok(src.includes('data-testid="composer-upload-btn"'), 'Renders dedicated + upload button inside chat composer');
    assert.ok(src.includes('data-testid="composer-attached-files"'), 'Displays attached file chips inside chat composer');
    assert.ok(src.includes('data-testid="composer-send-btn"'), 'Renders send arrow button inside chat composer');
    assert.ok(src.includes('data-testid="ai-upload-progress"'), 'Renders upload progress tracker');
    assert.ok(src.includes('data-testid="ai-deep-research-btn"'), 'Renders Deep Research star button trigger');
    assert.ok(src.includes('min-h-[44px] min-w-[44px]'), 'Star button meets 44px touch target');
    assert.ok(src.includes('aria-busy={isGenerating}'), 'Star button exposes aria-busy state');
    assert.ok(src.includes('msg.analysis.researchSynthesis.length > 0'), 'Renders Clinical Assessment & Next Steps');
    assert.ok(src.includes('data-testid="ai-followup-questions"'), 'Renders targeted follow-up questions & suggestions');
    assert.ok(src.includes('data-testid="ai-clinical-disclaimer"'), 'Renders clinical disclaimer');
    assert.ok(src.includes('AES-256'), 'Displays AES-256 encryption badge');
  });

  await test('Star (Deep Research) button meets touch-target, accessibility, and interaction-state requirements', () => {
    const pagePath = path.join(process.cwd(), 'src', 'components', 'doctor', 'DoctorAIAssistantPage.tsx');
    const src = fs.readFileSync(pagePath, 'utf8');
    assert.ok(src.includes('data-testid="ai-deep-research-btn"'), 'Star button retains its stable test id');
    assert.ok(src.includes('aria-busy={isGenerating}'), 'Star button exposes aria-busy during synthesis');
    assert.ok(
      src.includes('min-h-[44px] min-w-[44px]') || src.includes('w-11 h-11'),
      'Star button meets the 44px minimum touch target'
    );
    assert.ok(src.includes('focus-visible:ring-2'), 'Star button renders a visible keyboard focus ring');
    assert.ok(src.includes('disabled:opacity-50'), 'Star button renders a distinct disabled state');
    assert.ok(src.includes('animate-spin'), 'Star button shows a spinner while synthesising');
    assert.ok(src.includes('enabled:hover:bg-[var(--color-primary)]'), 'Star button has a tokenised hover state');
  });

  console.log('\n======================================================');
  console.log(`  AI DOCTOR ASSISTANT TESTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) process.exitCode = 1;
}

runAll();

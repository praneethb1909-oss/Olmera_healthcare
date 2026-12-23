/**
 * Olmera Healthcare - Seed & Verify Qdrant Cloud Medical RAG Collections
 *
 * Usage: npm run seed:qdrant
 *
 * Ensures `olmera_medical_kb` and `olmera_patient_records` exist with proper
 * keyword payload indexes, upserts all current curated guidelines (excluding
 * superseded guidelines), validates semantic retrieval, and exercises an
 * isolated patient record upsert -> filtered search -> GDPR delete roundtrip.
 */

import 'dotenv/config';
import {
  getQdrantConfig,
  ensureQdrantCollection,
  upsertQdrantPoints,
  searchQdrantPoints,
  deleteQdrantPatientPoints,
  getQdrantCollectionInfo,
} from '../../lib/qdrant';
import {
  CURATED_MEDICAL_KB,
  EMBEDDING_DIM,
  EVIDENCE_WEIGHTS,
  computeMedicalEmbedding,
  redactPhiForRag,
  tokenizeClinicalText,
  type EvidenceLevel,
} from '../services/ai/rag/medicalRagService';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

function rankHits(query: string, hits: Array<{ score: number; payload: Record<string, unknown> }>) {
  const qTokens = new Set(tokenizeClinicalText(query));
  return hits
    .map((hit) => {
      const p = hit.payload;
      const docTokens = Array.isArray(p.tokens) ? (p.tokens as string[]) : [];
      let overlap = 0;
      for (const qt of qTokens) {
        if (docTokens.includes(qt)) overlap++;
      }
      const kw = qTokens.size > 0 ? overlap / qTokens.size : 0;
      const sim = Math.max(0, Math.min(1, hit.score));
      const ev = String(p.evidence_level || 'institutional') as EvidenceLevel;
      const evBoost = EVIDENCE_WEIGHTS[ev] ?? 0.85;
      const pubYear = Number(p.publication_year) || 2026;
      const recency = Math.max(0.85, 1 - (2026 - pubYear) * 0.02);
      const rank = Number(((sim * 0.45 + kw * 0.4) * evBoost * recency + 0.15 * evBoost).toFixed(4));
      return { docId: String(p.doc_id || ''), score: sim, rank };
    })
    .sort((a, b) => b.rank - a.rank);
}

async function main() {
  const cfg = getQdrantConfig();
  console.log(`Connecting to Qdrant Cloud (${cfg.url})...`);

  const kbMeta = await ensureQdrantCollection(cfg.kbCollection, EMBEDDING_DIM, [
    'guideline_status',
    'category',
  ]);
  const ptMeta = await ensureQdrantCollection(cfg.patientCollection, EMBEDDING_DIM, [
    'patient_id',
    'category',
  ]);
  console.log(
    `Collections ready: ${cfg.kbCollection} (created=${kbMeta.created}), ${cfg.patientCollection} (created=${ptMeta.created})`
  );

  const currentDocs = CURATED_MEDICAL_KB.filter((d) => d.guidelineStatus !== 'superseded');
  const supersededCount = CURATED_MEDICAL_KB.length - currentDocs.length;

  const kbPoints = currentDocs.map((doc) => {
    const docText = `${doc.title}. ${doc.keywords.join(' ')}. ${doc.content}`;
    return {
      id: `${doc.id}::full`,
      vector: computeMedicalEmbedding(docText),
      payload: {
        doc_id: doc.id,
        chunk_id: `${doc.id}::full`,
        title: doc.title,
        source: doc.source,
        category: doc.category,
        publication_year: doc.publicationYear,
        evidence_level: doc.evidenceLevel,
        guideline_status: doc.guidelineStatus,
        last_validated_at: doc.lastValidatedAt,
        citation_ref: doc.citationRef,
        keywords: doc.keywords,
        excerpt: doc.content,
        tokens: tokenizeClinicalText(docText),
      },
    };
  });

  const { upserted } = await upsertQdrantPoints(cfg.kbCollection, kbPoints);
  assert(upserted === currentDocs.length, `Upserted ${upserted} current medical guidelines (excluded ${supersededCount} superseded)`);

  const kbInfo = await getQdrantCollectionInfo(cfg.kbCollection);
  assert((kbInfo?.pointsCount || 0) >= currentDocs.length, `${cfg.kbCollection} points_count=${kbInfo?.pointsCount}`);

  // Verify semantic retrieval accuracy
  const checks = [
    { q: 'First-line pharmacotherapy and BP target for hypertension (HTN)', expected: 'aha-acc-htn-2024' },
    { q: 'HbA1c goal and metformin SGLT2 therapy in type 2 diabetes', expected: 'ada-standards-2025' },
    { q: 'Warfarin and NSAID ibuprofen bleeding drug interaction', expected: 'olmera-rx-safety-protocol' },
  ];

  for (const c of checks) {
    const hits = await searchQdrantPoints(cfg.kbCollection, computeMedicalEmbedding(c.q), {
      limit: 5,
      filter: { must: [{ key: 'guideline_status', match: { value: 'current' } }] },
    });
    const ranked = rankHits(c.q, hits);
    assert(
      ranked[0]?.docId === c.expected,
      `Query "${c.q.slice(0, 42)}..." -> top hit ${ranked[0]?.docId} (expected ${c.expected})`
    );
  }

  // Verify isolated patient namespace + PHI redaction + GDPR deletion
  const testPatientId = '__olmera_seed_smoke_test__';
  const { sanitized } = redactPhiForRag(
    'Patient Name: Rohan Mehta email rohan@example.com prescribed metformin 500 mg daily for T2DM.'
  );
  assert(!sanitized.includes('rohan@example.com'), 'PHI email redacted prior to Qdrant upsert');

  await upsertQdrantPoints(cfg.patientCollection, [
    {
      id: `pt-${testPatientId}-rx1::0`,
      vector: computeMedicalEmbedding(`Metformin prescription ${sanitized}`),
      payload: {
        patient_id: testPatientId,
        doc_id: `pt-${testPatientId}-rx1`,
        chunk_id: `pt-${testPatientId}-rx1::0`,
        category: 'patient_record',
        title: 'Metformin Rx (2026-12-23)',
        excerpt: sanitized,
        tokens: tokenizeClinicalText(sanitized),
      },
    },
  ]);

  const ptHits = await searchQdrantPoints(cfg.patientCollection, computeMedicalEmbedding('metformin diabetes'), {
    limit: 3,
    filter: { must: [{ key: 'patient_id', match: { value: testPatientId } }] },
  });
  assert(ptHits.length === 1, 'Filtered patient_id search returned isolated test record');

  const wrongPtHits = await searchQdrantPoints(cfg.patientCollection, computeMedicalEmbedding('metformin diabetes'), {
    limit: 3,
    filter: { must: [{ key: 'patient_id', match: { value: '__other_patient__' } }] },
  });
  assert(wrongPtHits.length === 0, 'Cross-patient filter isolation verified (0 leaked records)');

  await deleteQdrantPatientPoints(cfg.patientCollection, testPatientId);
  const afterDelete = await getQdrantCollectionInfo(cfg.patientCollection);
  assert((afterDelete?.pointsCount || 0) === 0, `Synthetic test patient record deleted (points_count=${afterDelete?.pointsCount})`);

  console.log('\nQdrant Cloud Medical RAG seed & verification completed successfully!');
}

main().catch((err) => {
  console.error('Qdrant seed failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

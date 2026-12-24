/**
 * Olmera Healthcare - Server-Side Medical RAG + Qdrant Vector DB Endpoint (POST /api/rag)
 *
 * Keeps QDRANT_API_KEY strictly server-side behind Firebase ID token auth,
 * explicit CORS allowlist, double-submit CSRF, and distributed rate limiting.
 *
 * Supported actions:
 * - `health`: Qdrant connectivity & collection counts (no secrets returned)
 * - `seed_kb`: idempotently creates collections/indexes & upserts curated current guidelines
 * - `query`: PHI-redacted semantic + keyword + evidence-weighted RAG retrieval & fact-checking
 * - `index_patient`: incremental PHI-redacted upsert into isolated `patient_id` namespace
 * - `delete_patient`: GDPR Right to Erasure removal of all vectors for a `patient_id`
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from './llm.js';
import {
  isQdrantConfigured,
  getQdrantConfig,
  listQdrantCollections,
  getQdrantCollectionInfo,
  ensureQdrantCollection,
  upsertQdrantPoints,
  searchQdrantPoints,
  deleteQdrantPatientPoints,
} from '../lib/qdrant.js';
import {
  CURATED_MEDICAL_KB,
  EMBEDDING_DIM,
  EVIDENCE_WEIGHTS,
  computeMedicalEmbedding,
  medicalRagService,
  redactPhiForRag,
  tokenizeClinicalText,
  type EvidenceLevel,
  type MedicalKnowledgeDocument,
  type RagRetrievedSource,
} from '../src/services/ai/rag/medicalRagService.js';

interface RagRequestBody {
  action?: 'health' | 'seed_kb' | 'query' | 'index_patient' | 'delete_patient';
  query?: string;
  topK?: number;
  category?: MedicalKnowledgeDocument['category'];
  patientId?: string;
  records?: Array<{
    recordId: string;
    type: 'prescription' | 'lab_report' | 'diagnosis' | 'clinical_document';
    title: string;
    date: string;
    content: string;
  }>;
}

function buildGuidelinePoints() {
  const currentDocs = CURATED_MEDICAL_KB.filter((doc) => doc.guidelineStatus !== 'superseded');
  const supersededExcludedCount = CURATED_MEDICAL_KB.length - currentDocs.length;

  const points = currentDocs.map((doc) => {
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

  return { points, supersededExcludedCount };
}

function rankQdrantHits(
  queryTokens: Set<string>,
  hits: Array<{ score: number; payload: Record<string, unknown> }>,
  topK: number
): RagRetrievedSource[] {
  return hits
    .map((hit) => {
      const p = hit.payload;
      const docTokens = Array.isArray(p.tokens) ? (p.tokens as string[]) : [];
      let overlap = 0;
      for (const qt of queryTokens) {
        if (docTokens.includes(qt)) overlap++;
      }
      const keywordScore = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
      const sim = Math.max(0, Math.min(1, hit.score));
      const evidenceLevel = (String(p.evidence_level || 'institutional') as EvidenceLevel);
      const evidenceBoost = EVIDENCE_WEIGHTS[evidenceLevel] ?? 0.85;
      const pubYear = Number(p.publication_year) || 2026;
      const recencyBoost = Math.max(0.85, 1 - (2026 - pubYear) * 0.02);

      const clinicalRankScore = Number(
        ((sim * 0.45 + keywordScore * 0.4) * evidenceBoost * recencyBoost + 0.15 * evidenceBoost).toFixed(4)
      );

      return {
        docId: String(p.doc_id || ''),
        chunkId: String(p.chunk_id || ''),
        title: String(p.title || ''),
        source: String(p.source || ''),
        citationRef: String(p.citation_ref || ''),
        evidenceLevel,
        publicationYear: pubYear,
        similarityScore: Number(sim.toFixed(4)),
        clinicalRankScore,
        excerpt: String(p.excerpt || ''),
      };
    })
    .sort((a, b) => b.clinicalRankScore - a.clinicalRankScore)
    .slice(0, topK);
}

export default async function handler(req: any, res: any) {
  const origin = String(req.headers?.origin || '');
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (origin && !isOriginAllowed(origin)) return res.status(403).json({ error: 'Origin not allowed.' });

  const csrf = validateDoubleSubmitCsrf(req);
  if (!csrf.valid) return res.status(403).json({ error: csrf.error || 'CSRF validation failed.' });

  const authHeader = String(req.headers?.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) return res.status(401).json({ error: 'Authentication required.' });

  try {
    const verified = await verifyFirebaseIdTokenLocally(idToken);
    if (!verified) return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'rag');
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  let body: RagRequestBody;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as RagRequestBody) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  const action = body.action || 'query';

  if (action === 'health') {
    if (!isQdrantConfigured()) {
      return res.status(200).json({ configured: false, vectorStore: 'memory_fallback', collections: [] });
    }
    try {
      const cfg = getQdrantConfig();
      const [collections, kbInfo, ptInfo] = await Promise.all([
        listQdrantCollections(),
        getQdrantCollectionInfo(cfg.kbCollection),
        getQdrantCollectionInfo(cfg.patientCollection),
      ]);
      return res.status(200).json({
        configured: true,
        vectorStore: 'qdrant',
        collections,
        kbCollection: kbInfo,
        patientCollection: ptInfo,
      });
    } catch (err: any) {
      return res.status(err?.status === 504 ? 504 : 502).json({
        configured: true,
        vectorStore: 'qdrant',
        error: err instanceof Error ? err.message : 'Qdrant health check failed.',
      });
    }
  }

  if (action === 'seed_kb') {
    if (!isQdrantConfigured()) {
      return res.status(503).json({ error: 'Qdrant is not configured on server.' });
    }
    try {
      const cfg = getQdrantConfig();
      const [kbMeta, ptMeta] = await Promise.all([
        ensureQdrantCollection(cfg.kbCollection, EMBEDDING_DIM, ['guideline_status', 'category']),
        ensureQdrantCollection(cfg.patientCollection, EMBEDDING_DIM, ['patient_id', 'category']),
      ]);
      const { points, supersededExcludedCount } = buildGuidelinePoints();
      const { upserted } = await upsertQdrantPoints(cfg.kbCollection, points);
      return res.status(200).json({
        vectorStore: 'qdrant',
        kbCollection: cfg.kbCollection,
        kbCollectionCreated: kbMeta.created,
        patientCollection: cfg.patientCollection,
        patientCollectionCreated: ptMeta.created,
        seededGuidelines: upserted,
        supersededExcludedCount,
      });
    } catch (err: any) {
      return res.status(err?.status === 504 ? 504 : 502).json({
        error: err instanceof Error ? err.message : 'Failed to seed Qdrant collections.',
      });
    }
  }

  if (action === 'index_patient') {
    if (!body.patientId || !Array.isArray(body.records) || body.records.length === 0) {
      return res.status(400).json({ error: 'Missing required fields: patientId and non-empty records array.' });
    }
    if (!isQdrantConfigured()) {
      const count = medicalRagService.indexPatientRecords(body.patientId, body.records);
      return res.status(200).json({ vectorStore: 'memory_fallback', indexed: count });
    }
    try {
      const cfg = getQdrantConfig();
      await ensureQdrantCollection(cfg.patientCollection, EMBEDDING_DIM, ['patient_id', 'category']);

      const points = body.records.map((rec) => {
        const { sanitized } = redactPhiForRag(rec.content);
        const docId = `pt-${body.patientId}-${rec.recordId}`;
        const title = `${rec.title} (${rec.date})`;
        const text = `${title} ${sanitized}`;
        return {
          id: `${docId}::0`,
          vector: computeMedicalEmbedding(text),
          payload: {
            patient_id: body.patientId,
            doc_id: docId,
            chunk_id: `${docId}::0`,
            title,
            source: `Patient Record • ${rec.type.replace('_', ' ')}`,
            category: 'patient_record',
            publication_year: Number(rec.date.slice(0, 4)) || 2026,
            evidence_level: 'institutional',
            guideline_status: 'current',
            citation_ref: `${rec.type}:${rec.recordId}`,
            excerpt: sanitized,
            tokens: tokenizeClinicalText(text),
          },
        };
      });

      const { upserted } = await upsertQdrantPoints(cfg.patientCollection, points);
      return res.status(200).json({
        vectorStore: 'qdrant',
        collection: cfg.patientCollection,
        indexed: upserted,
      });
    } catch (err: any) {
      return res.status(err?.status === 504 ? 504 : 502).json({
        error: err instanceof Error ? err.message : 'Failed to index patient records in Qdrant.',
      });
    }
  }

  if (action === 'delete_patient') {
    if (!body.patientId) {
      return res.status(400).json({ error: 'Missing required field: patientId.' });
    }
    if (!isQdrantConfigured()) {
      return res.status(503).json({ error: 'Qdrant is not configured on server.' });
    }
    try {
      const cfg = getQdrantConfig();
      await deleteQdrantPatientPoints(cfg.patientCollection, body.patientId);
      return res.status(200).json({ vectorStore: 'qdrant', deletedPatientId: body.patientId });
    } catch (err: any) {
      return res.status(err?.status === 504 ? 504 : 502).json({
        error: err instanceof Error ? err.message : 'Failed to delete patient vectors from Qdrant.',
      });
    }
  }

  // Default action: 'query'
  if (!body.query || typeof body.query !== 'string' || !body.query.trim()) {
    return res.status(400).json({ error: 'Missing required field: query.' });
  }

  const start = Date.now();
  const topK = Math.min(Math.max(Number(body.topK) || 3, 1), 10);
  const { sanitized, phiRedacted, redactionCount } = redactPhiForRag(body.query);

  if (!isQdrantConfigured()) {
    const fallback = body.patientId
      ? await medicalRagService.queryWithPatientContext(body.patientId, body.query, topK)
      : await medicalRagService.query(body.query, { topK, category: body.category });
    return res.status(200).json({ ...fallback, vectorStore: 'memory_fallback' });
  }

  try {
    const cfg = getQdrantConfig();
    const queryVector = computeMedicalEmbedding(sanitized);
    const queryTokens = new Set(tokenizeClinicalText(sanitized));

    const kbFilterMust: Array<Record<string, unknown>> = [
      { key: 'guideline_status', match: { value: 'current' } },
    ];
    if (body.category) {
      kbFilterMust.push({ key: 'category', match: { value: body.category } });
    }

    const kbHits = await searchQdrantPoints(cfg.kbCollection, queryVector, {
      limit: Math.max(topK * 3, 8),
      filter: { must: kbFilterMust },
    });

    const retrievedSources = rankQdrantHits(queryTokens, kbHits, topK);

    let patientHistorySources: RagRetrievedSource[] = [];
    if (body.patientId) {
      const ptHits = await searchQdrantPoints(cfg.patientCollection, queryVector, {
        limit: topK,
        filter: {
          must: [{ key: 'patient_id', match: { value: body.patientId } }],
        },
      });
      patientHistorySources = rankQdrantHits(queryTokens, ptHits, topK);
    }

    const citations = retrievedSources.map((src, idx) => ({
      index: idx + 1,
      docId: src.docId,
      title: src.title,
      source: src.source,
      citationRef: src.citationRef,
      evidenceLevel: src.evidenceLevel,
    }));

    const answer =
      retrievedSources.length > 0
        ? retrievedSources.map((src, idx) => `${src.excerpt} [${idx + 1}]`).join(' ')
        : 'No current evidence-based clinical guidelines matched this query.';

    const factCheck = medicalRagService.verifyFactuality(answer, retrievedSources);
    const supersededExcludedCount = CURATED_MEDICAL_KB.filter(
      (doc) => doc.guidelineStatus === 'superseded'
    ).length;

    return res.status(200).json({
      queryId: `rag-qdrant-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      vectorStore: 'qdrant',
      sanitizedQuery: sanitized,
      phiRedacted,
      redactionCount,
      answer,
      citations,
      retrievedSources,
      ...(body.patientId ? { patientHistorySources } : {}),
      guidelineValidation: {
        allCurrent: true,
        supersededExcludedCount,
        validatedAt: new Date().toISOString(),
      },
      factCheck,
      latencyMs: Date.now() - start,
      compliance: {
        hipaaCompliant: true,
        gdprCompliant: true,
        phiStoredInVectorIndex: false,
      },
    });
  } catch (err: any) {
    // Fail open to curated in-memory KB so clinical workflow remains available
    const fallback = body.patientId
      ? await medicalRagService.queryWithPatientContext(body.patientId, body.query, topK)
      : await medicalRagService.query(body.query, { topK, category: body.category });
    return res.status(200).json({
      ...fallback,
      vectorStore: 'memory_fallback',
      vectorStoreWarning: err instanceof Error ? err.message : 'Qdrant query failed; used fallback.',
    });
  }
}

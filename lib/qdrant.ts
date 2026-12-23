/**
 * Olmera Healthcare - Shared Qdrant Cloud Vector DB Client (Server-Side Only)
 *
 * Uses Qdrant's HTTPS REST API via native fetch (zero extra npm dependencies),
 * matching the pattern in `lib/redis.ts` and explicit AbortController timeouts
 * matching `api/kumo-predict.ts` / `api/ocr.ts`.
 *
 * Reads QDRANT_URL (or VECTOR_DB_URL) and QDRANT_API_KEY (or VECTOR_DB_API_KEY)
 * from process.env. Never import this module in client-side browser bundles.
 */

import { createHash } from 'node:crypto';

export const DEFAULT_KB_COLLECTION = 'olmera_medical_kb';
export const DEFAULT_PATIENT_COLLECTION = 'olmera_patient_records';
export const QDRANT_REQUEST_TIMEOUT_MS = 15_000;

export interface QdrantConfig {
  url: string;
  apiKey: string;
  kbCollection: string;
  patientCollection: string;
}

export interface QdrantPointInput {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
}

export interface QdrantSearchHit {
  id: string | number;
  score: number;
  payload: Record<string, unknown>;
}

export interface QdrantCollectionSummary {
  name: string;
  pointsCount?: number;
  status?: string;
}

export function isQdrantConfigured(): boolean {
  const url = process.env.QDRANT_URL || process.env.VECTOR_DB_URL;
  const apiKey = process.env.QDRANT_API_KEY || process.env.VECTOR_DB_API_KEY;
  return Boolean(url && apiKey);
}

export function getQdrantConfig(): QdrantConfig {
  const rawUrl = process.env.QDRANT_URL || process.env.VECTOR_DB_URL || '';
  const apiKey = process.env.QDRANT_API_KEY || process.env.VECTOR_DB_API_KEY || '';
  if (!rawUrl || !apiKey) {
    throw new Error(
      'Qdrant is not configured. Set QDRANT_URL and QDRANT_API_KEY in your server environment.'
    );
  }
  return {
    url: rawUrl.trim().replace(/\/+$/, ''),
    apiKey: apiKey.trim(),
    kbCollection: (process.env.QDRANT_COLLECTION_KB || DEFAULT_KB_COLLECTION).trim(),
    patientCollection: (process.env.QDRANT_COLLECTION_PATIENTS || DEFAULT_PATIENT_COLLECTION).trim(),
  };
}

/**
 * Converts an arbitrary deterministic document/chunk key (e.g. `aha-acc-htn-2024::full`)
 * into a stable RFC-4122-shaped UUID accepted by Qdrant point IDs.
 */
export function deterministicPointId(logicalKey: string): string {
  const hash = createHash('sha256').update(logicalKey).digest();
  const bytes = Uint8Array.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5 marker
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function qdrantRequest<T = any>(
  path: string,
  init: RequestInit = {},
  timeoutMs = QDRANT_REQUEST_TIMEOUT_MS
): Promise<{ status: number; data: T }> {
  const cfg = getQdrantConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cfg.url}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'api-key': cfg.apiKey,
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const snippet = errText ? `: ${errText.slice(0, 200)}` : '';
      const err = new Error(`Qdrant request failed (${resp.status})${snippet}`) as Error & {
        status?: number;
      };
      err.status = resp.status;
      throw err;
    }

    const data = (await resp.json()) as T;
    return { status: resp.status, data };
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      const timeoutErr = new Error(`Qdrant request timed out after ${timeoutMs}ms.`) as Error & {
        status?: number;
      };
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function listQdrantCollections(): Promise<string[]> {
  const { data } = await qdrantRequest<{ result?: { collections?: Array<{ name: string }> } }>(
    '/collections',
    { method: 'GET' }
  );
  return (data?.result?.collections || []).map((c) => c.name);
}

export async function getQdrantCollectionInfo(collectionName: string): Promise<QdrantCollectionSummary | null> {
  try {
    const { data } = await qdrantRequest<{
      result?: { points_count?: number; status?: string };
    }>(`/collections/${encodeURIComponent(collectionName)}`, { method: 'GET' });
    return {
      name: collectionName,
      pointsCount: data?.result?.points_count ?? 0,
      status: data?.result?.status,
    };
  } catch (err: any) {
    if (err?.status === 404) return null;
    throw err;
  }
}

/**
 * Ensures a Qdrant collection exists with Cosine distance and optional keyword payload indexes.
 */
export async function ensureQdrantCollection(
  collectionName: string,
  vectorSize: number,
  keywordIndexFields: string[] = []
): Promise<{ created: boolean }> {
  const existing = await getQdrantCollectionInfo(collectionName);
  let created = false;

  if (!existing) {
    await qdrantRequest(`/collections/${encodeURIComponent(collectionName)}`, {
      method: 'PUT',
      body: JSON.stringify({
        vectors: {
          size: vectorSize,
          distance: 'Cosine',
        },
      }),
    });
    created = true;
  }

  for (const field of keywordIndexFields) {
    await qdrantRequest(`/collections/${encodeURIComponent(collectionName)}/index?wait=true`, {
      method: 'PUT',
      body: JSON.stringify({
        field_name: field,
        field_schema: 'keyword',
      }),
    }).catch((err: any) => {
      // Ignore only "already exists" conflicts; rethrow unexpected failures
      if (err?.status !== 409) throw err;
    });
  }

  return { created };
}

export async function upsertQdrantPoints(
  collectionName: string,
  points: QdrantPointInput[]
): Promise<{ upserted: number }> {
  if (points.length === 0) return { upserted: 0 };

  const normalized = points.map((p) => ({
    id: deterministicPointId(p.id),
    vector: p.vector,
    payload: {
      logical_id: p.id,
      ...p.payload,
    },
  }));

  await qdrantRequest(`/collections/${encodeURIComponent(collectionName)}/points?wait=true`, {
    method: 'PUT',
    body: JSON.stringify({ points: normalized }),
  });

  return { upserted: normalized.length };
}

export async function searchQdrantPoints(
  collectionName: string,
  vector: number[],
  options?: {
    limit?: number;
    filter?: Record<string, unknown>;
    scoreThreshold?: number;
  }
): Promise<QdrantSearchHit[]> {
  const body: Record<string, unknown> = {
    vector,
    limit: options?.limit ?? 5,
    with_payload: true,
    with_vector: false,
  };
  if (options?.filter) body.filter = options.filter;
  if (typeof options?.scoreThreshold === 'number') body.score_threshold = options.scoreThreshold;

  const { data } = await qdrantRequest<{
    result?: Array<{ id: string | number; score: number; payload?: Record<string, unknown> }>;
  }>(`/collections/${encodeURIComponent(collectionName)}/points/search`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

  return (data?.result || []).map((hit) => ({
    id: hit.id,
    score: hit.score,
    payload: hit.payload || {},
  }));
}

/**
 * Deletes all points belonging to a given patient (GDPR Right to Erasure / cleanup).
 */
export async function deleteQdrantPatientPoints(
  collectionName: string,
  patientId: string
): Promise<void> {
  await qdrantRequest(`/collections/${encodeURIComponent(collectionName)}/points/delete?wait=true`, {
    method: 'POST',
    body: JSON.stringify({
      filter: {
        must: [
          {
            key: 'patient_id',
            match: { value: patientId },
          },
        ],
      },
    }),
  });
}

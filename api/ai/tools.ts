/**
 * Olmera Healthcare - Consolidated Server-Side Clinical AI Tools Endpoint
 *
 * Serves both:
 * - POST /api/ocr (via vercel.json rewrite ?tool=ocr)
 * - POST /api/kumo-predict (via vercel.json rewrite ?tool=kumo-predict)
 *
 * Preserves identical CORS, double-submit CSRF, Firebase ID token verification,
 * per-tool distributed rate-limit buckets, timeouts, and response formats.
 */

import {
  isOriginAllowed,
  validateDoubleSubmitCsrf,
  checkPersistentRateLimit,
  verifyFirebaseIdTokenLocally,
} from '../llm.js';

const FIXED_TEMPERATURE = 0.1;
export const OCR_PROVIDER_TIMEOUT_MS = 18_000;
// Total wall-clock budget for the Gemini OCR fallback across all candidate models.
export const OCR_TOTAL_BUDGET_MS = 26_000;
const DEPRECATED_GEMINI_OCR_MODELS = new Set(['gemini-2.0-flash', 'gemini-2.5-flash']);
export const KUMO_REQUEST_TIMEOUT_MS = 30_000;

const DEFAULT_KUMO_ENDPOINT =
  'https://ai.api.nvidia.com/v1/structured-data/nvidia/kumo-relational/predictions';

export interface OcrProviderFetchResult {
  ok: boolean;
  status: number;
  data?: any;
  timedOut: boolean;
  error?: string;
}

export async function fetchOcrProviderJson(params: {
  url: string;
  init: RequestInit;
  providerLabel: string;
  timeoutMs?: number;
}): Promise<OcrProviderFetchResult> {
  const timeoutMs = params.timeoutMs ?? OCR_PROVIDER_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(params.url, {
      ...params.init,
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        timedOut: false,
        error: `${params.providerLabel} returned ${resp.status}.`,
      };
    }
    const data = await resp.json();
    return { ok: true, status: resp.status, data, timedOut: false };
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return {
        ok: false,
        status: 504,
        timedOut: true,
        error: `${params.providerLabel} request timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      status: 502,
      timedOut: false,
      error: `${params.providerLabel} request failed.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callKumoUpstream(params: {
  endpoint: string;
  apiKey: string;
  payload: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data?: unknown; timedOut?: boolean; error?: string }> {
  const timeoutMs = params.timeoutMs ?? KUMO_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const upstream = await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(params.payload),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return {
        ok: false,
        status: 502,
        error: `Upstream Kumo Relational service returned ${upstream.status}.`,
      };
    }

    const data = await upstream.json();
    return { ok: true, status: 200, data };
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return {
        ok: false,
        status: 504,
        timedOut: true,
        error: `Upstream Kumo Relational request timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'Internal server error calling Kumo Relational API.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface OcrApiRequest {
  fileName?: string;
  mimeType?: string;
  base64Data?: string;
  rawText?: string;
  isHandwritten?: boolean;
}

function resolveAiTool(req: any): 'ocr' | 'kumo-predict' | null {
  const queryTool = String(req.query?.tool || '').toLowerCase();
  if (queryTool === 'ocr' || queryTool === 'kumo-predict') return queryTool;
  const url = String(req.url || '').toLowerCase();
  if (url.includes('/api/ocr')) return 'ocr';
  if (url.includes('/api/kumo-predict')) return 'kumo-predict';
  return null;
}

async function handleOcrRequest(req: any, res: any) {
  let body: OcrApiRequest;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as OcrApiRequest) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 100) : 'image/jpeg';
  const base64Data =
    typeof body.base64Data === 'string' && body.base64Data.length <= 10_000_000 ? body.base64Data : '';
  const suppliedText = typeof body.rawText === 'string' ? body.rawText.trim().slice(0, 20000) : '';

  if (!base64Data && !suppliedText) {
    return res.status(400).json({ error: 'Provide base64Data or rawText for medical document processing.' });
  }

  let extractedText = suppliedText;
  let ocrProvider: 'google_vision' | 'gemini_vision' | 'supplied_text' | 'unconfigured' = suppliedText
    ? 'supplied_text'
    : 'unconfigured';
  const providerErrors: Array<{ provider: string; status: number; timedOut: boolean; error: string }> = [];

  try {
    const visionKey = process.env.GOOGLE_VISION_API_KEY;
    if (!extractedText && base64Data && visionKey) {
      const visionResult = await fetchOcrProviderJson({
        url: `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(visionKey)}`,
        providerLabel: 'Google Cloud Vision',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requests: [
              {
                image: { content: base64Data },
                features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
              },
            ],
          }),
        },
      });
      if (visionResult.ok) {
        const text = visionResult.data?.responses?.[0]?.fullTextAnnotation?.text || '';
        if (text.trim()) {
          extractedText = text.trim();
          ocrProvider = 'google_vision';
        }
      } else if (visionResult.error) {
        providerErrors.push({
          provider: 'google_vision',
          status: visionResult.status,
          timedOut: visionResult.timedOut,
          error: visionResult.error,
        });
      }
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    if (!extractedText && base64Data && geminiKey) {
      const configuredModel = (process.env.GEMINI_OCR_MODEL || '').trim();
      const validConfigured =
        configuredModel && !DEPRECATED_GEMINI_OCR_MODELS.has(configuredModel)
          ? configuredModel
          : '';
      const candidateModels = Array.from(
        new Set(
          [validConfigured, 'gemini-2.0-flash', 'gemini-2.5-flash'].filter(Boolean)
        )
      );
      const geminiBudgetStart = Date.now();
      for (const geminiModel of candidateModels) {
        const remainingMs = OCR_TOTAL_BUDGET_MS - (Date.now() - geminiBudgetStart);
        if (remainingMs < 3_000) break;
        const perModelTimeout = Math.min(OCR_PROVIDER_TIMEOUT_MS, remainingMs);
        const geminiResult = await fetchOcrProviderJson({
          url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
          providerLabel: `Gemini Vision (${geminiModel})`,
          timeoutMs: perModelTimeout,
          init: {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text:
                        'Transcribe ALL visible handwritten and printed text from this prescription accurately, preserving line breaks. ' +
                        'For every numbered medication, keep the medicine name + strength on its own line (e.g. "1. Amoxicillin 500 mg") ' +
                        'and its instructions directly below starting with "- " (e.g. "- Take 1 capsule thrice daily for 7 days."). ' +
                        'Include the doctor name, date, and patient details. Do not invent or omit any medicine.',
                    },
                    { inlineData: { mimeType, data: base64Data } },
                  ],
                },
              ],
              generationConfig: { temperature: FIXED_TEMPERATURE, maxOutputTokens: 2048 },
            }),
          },
        });
        if (geminiResult.ok) {
          const text = geminiResult.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          if (text.trim()) {
            extractedText = text.trim();
            ocrProvider = 'gemini_vision';
            break;
          }
        } else if (geminiResult.error) {
          providerErrors.push({
            provider: `gemini_vision:${geminiModel}`,
            status: geminiResult.status,
            timedOut: geminiResult.timedOut,
            error: geminiResult.error,
          });
        }
      }
    }

    if (!extractedText && providerErrors.some((e) => e.timedOut)) {
      return res.status(504).json({
        error: 'External OCR provider request timed out before extracting text.',
        timedOut: true,
        ocrProvider,
        providerErrors,
      });
    }

    let medGemmaStructured: Record<string, unknown> | null = null;
    let medGemmaTimedOut = false;
    const medGemmaUrl = process.env.MEDGEMMA_API_URL;
    const medGemmaKey = process.env.MEDGEMMA_API_KEY;
    if (extractedText && medGemmaUrl && medGemmaKey) {
      const mgResult = await fetchOcrProviderJson({
        url: medGemmaUrl,
        providerLabel: 'MedGemma',
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${medGemmaKey}`,
          },
          body: JSON.stringify({
            model: process.env.MEDGEMMA_MODEL || 'google/medgemma-27b-text-it',
            temperature: FIXED_TEMPERATURE,
            max_tokens: 1500,
            messages: [
              {
                role: 'system',
                content:
                  'You are MedGemma for Olmera Healthcare. Extract structured JSON with keys: documentType, conditions, medications, labs, allergies. Derive strictly from provided text.',
              },
              { role: 'user', content: extractedText },
            ],
          }),
        },
      });
      if (mgResult.ok) {
        const content = mgResult.data?.choices?.[0]?.message?.content || '';
        try {
          medGemmaStructured = JSON.parse(content);
        } catch {
          medGemmaStructured = { rawOutput: content };
        }
      } else if (mgResult.error) {
        medGemmaTimedOut = mgResult.timedOut;
        providerErrors.push({
          provider: 'medgemma',
          status: mgResult.status,
          timedOut: mgResult.timedOut,
          error: mgResult.error,
        });
      }
    }

    return res.status(200).json({
      extractedText,
      ocrProvider,
      medGemmaStructured,
      medGemmaConnected: Boolean(medGemmaUrl && medGemmaKey),
      ...(medGemmaTimedOut ? { medGemmaTimedOut: true } : {}),
      ...(providerErrors.length > 0 ? { providerErrors } : {}),
      temperatureUsed: FIXED_TEMPERATURE,
      requiresClinicianReview: true,
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error processing medical document.' });
  }
}

async function handleKumoRequest(req: any, res: any) {
  const apiKey = process.env.NVIDIA_KUMO_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'NVIDIA Kumo Relational API key not configured on server.' });
  }

  let body: Record<string, unknown>;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as Record<string, unknown>) || {};
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }

  if (!body.task || !body.schema || !body.context || !body.predict) {
    return res.status(400).json({
      error: 'Missing required Kumo Relational fields: task, schema, context, and predict.',
    });
  }

  const endpoint = process.env.NVIDIA_KUMO_ENDPOINT || DEFAULT_KUMO_ENDPOINT;
  const payload = {
    model: 'kumo-relational',
    ...body,
  };

  const result = await callKumoUpstream({ endpoint, apiKey, payload });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.status(200).json(result.data);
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

  const tool = resolveAiTool(req);
  if (!tool) {
    return res.status(404).json({ error: 'Unknown AI tool route. Expected ocr or kumo-predict.' });
  }

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  const bucket = tool === 'kumo-predict' ? 'kumo' : 'ocr';
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, bucket);
    if (rateStatus.limited) return res.status(429).json({ error: 'Rate limit exceeded. Please wait before retrying.' });
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  if (tool === 'ocr') {
    return handleOcrRequest(req, res);
  }
  return handleKumoRequest(req, res);
}

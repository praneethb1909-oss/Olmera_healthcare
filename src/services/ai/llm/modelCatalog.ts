/**
 * Olmera Healthcare - AI Doctor Assistant Model Catalog
 *
 * Single source of truth for the LLM architecture used exclusively by the
 * AI Doctor Assistant. It declares one Primary Medical LLM, four supporting
 * multimodal/general/predictive models, and the offline fallback engine that
 * the continuous training pipeline iteratively improves.
 */

export type ModelRole =
  | 'primary_medical'
  | 'multimodal_support'
  | 'general_support'
  | 'predictive_support'
  | 'relational_support'
  | 'offline_fallback';

/** Fixed routing target used when dispatching a model through /api/llm. */
export type ModelProxyProvider = 'nvidia' | 'gemini' | 'local';

export interface OlmeraModelDescriptor {
  /** Stable identifier used across the UI, audit trail and training samples. */
  id: string;
  label: string;
  role: ModelRole;
  /** Upstream model identifier passed to the provider. */
  apiModel?: string;
  proxyProvider: ModelProxyProvider;
  summary: string;
  capabilities: string[];
  /** Whether the model can generate free-text clinical answers directly. */
  chatCapable: boolean;
  /** Whether the model accepts image / PDF / video attachments. */
  multimodal: boolean;
  costPer1kPromptTokens: number;
  costPer1kCompletionTokens: number;
}

/** Primary Medical LLM — the core clinical reasoning model. */
export const PRIMARY_MEDICAL_MODEL_ID = 'google/medgemma-27b-text-it';

/** Offline / fallback engine that the training pipeline iteratively improves. */
export const FALLBACK_ENGINE_ID = 'olmera-clinical-research-engine';

export const OLMERA_MODEL_CATALOG: OlmeraModelDescriptor[] = [
  {
    id: PRIMARY_MEDICAL_MODEL_ID,
    label: 'MedGemma 27B (Text-IT)',
    role: 'primary_medical',
    apiModel: 'google/medgemma-27b-text-it',
    proxyProvider: 'nvidia',
    summary: 'Primary medical reasoning model for clinical insights, differentials and treatment planning.',
    capabilities: ['Clinical reasoning', 'Differential diagnosis', 'Treatment planning', 'Guideline grounding'],
    chatCapable: true,
    multimodal: false,
    costPer1kPromptTokens: 0.0015,
    costPer1kCompletionTokens: 0.0045,
  },
  {
    id: 'gemini-2.0-flash',
    label: 'Gemini 2.0 Flash',
    role: 'multimodal_support',
    apiModel: 'gemini-2.0-flash',
    proxyProvider: 'gemini',
    summary: 'Low-latency multimodal support for images, PDFs and video frames plus general reasoning.',
    capabilities: ['Multimodal input', 'OCR', 'Fast general reasoning', 'Long context'],
    chatCapable: true,
    multimodal: true,
    costPer1kPromptTokens: 0.0001,
    costPer1kCompletionTokens: 0.0004,
  },
  {
    id: 'mistralai/mistral-large-4-1t-a52b',
    label: 'Mistral Large',
    role: 'general_support',
    apiModel: 'mistralai/mistral-large-4-1t-a52b',
    proxyProvider: 'nvidia',
    summary: 'General-purpose large model for summarisation, rewriting into plain language and long-context reasoning.',
    capabilities: ['General reasoning', 'Summarisation', 'Plain-language rewriting', 'Long context'],
    chatCapable: true,
    multimodal: false,
    costPer1kPromptTokens: 0.002,
    costPer1kCompletionTokens: 0.006,
  },
  {
    id: 'NVIDIABuild-Autogen-42',
    label: 'NVIDIA Build Autogen-42',
    role: 'predictive_support',
    apiModel: 'NVIDIABuild-Autogen-42',
    proxyProvider: 'nvidia',
    summary: 'Predictive/agentic model used for structured forecasting and orchestration of clinical steps.',
    capabilities: ['Structured output', 'Predictive scoring', 'Agentic orchestration'],
    chatCapable: true,
    multimodal: false,
    costPer1kPromptTokens: 0.0008,
    costPer1kCompletionTokens: 0.0025,
  },
  {
    id: 'kumo-relational',
    label: 'Kumo Relational',
    role: 'relational_support',
    apiModel: 'kumo-relational',
    proxyProvider: 'nvidia',
    summary: 'Relational/structured-data model that predicts links across patient records, labs and medications.',
    capabilities: ['Relational prediction', 'Tabular/GNN signals', 'Cross-file correlation'],
    chatCapable: false,
    multimodal: false,
    costPer1kPromptTokens: 0.0005,
    costPer1kCompletionTokens: 0.0015,
  },
  {
    id: FALLBACK_ENGINE_ID,
    label: 'Olmera Clinical Research Engine',
    role: 'offline_fallback',
    proxyProvider: 'local',
    summary: 'Deterministic offline engine that guarantees safe, non-fabricated answers and is continuously improved by the training pipeline.',
    capabilities: ['Offline availability', 'Deterministic rules', 'Non-fabricated guidance', 'Continuously refined'],
    chatCapable: true,
    multimodal: false,
    costPer1kPromptTokens: 0,
    costPer1kCompletionTokens: 0,
  },
];

const CATALOG_BY_ID = new Map(OLMERA_MODEL_CATALOG.map((m) => [m.id, m]));

export function listModels(): OlmeraModelDescriptor[] {
  return OLMERA_MODEL_CATALOG;
}

export function getModelDescriptor(id: string): OlmeraModelDescriptor | undefined {
  return CATALOG_BY_ID.get(id);
}

export function isKnownModelId(id: string): boolean {
  return CATALOG_BY_ID.has(id);
}

/** Supporting models = everything except the primary and the offline fallback. */
export function listSupportingModels(): OlmeraModelDescriptor[] {
  return OLMERA_MODEL_CATALOG.filter((m) => m.role !== 'primary_medical' && m.role !== 'offline_fallback');
}

export function listChatCapableModels(): OlmeraModelDescriptor[] {
  return OLMERA_MODEL_CATALOG.filter((m) => m.chatCapable);
}

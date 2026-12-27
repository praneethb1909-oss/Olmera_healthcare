/**
 * Olmera Healthcare - AI Doctor Assistant Model Selection Service
 *
 * Persists a clinician's preferred model configuration (primary medical model,
 * enabled supporting models, and the offline fallback) and resolves it into an
 * ordered execution plan consumed by the assistant engine.
 *
 * Persistence is best-effort: the local cache is the synchronous source of
 * truth, and Firestore (`user_ai_preferences/{uid}`) syncs across devices.
 */

import { auth, db } from '../../../lib/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import {
  FALLBACK_ENGINE_ID,
  getModelDescriptor,
  isKnownModelId,
  listSupportingModels,
  PRIMARY_MEDICAL_MODEL_ID,
  type ModelRole,
  type ModelProxyProvider,
} from './modelCatalog';

export interface ModelConfiguration {
  /** Primary Medical LLM used first for clinical reasoning. */
  primaryModelId: string;
  /** Supporting multimodal/general/predictive models enabled for enrichment. */
  supportingModelIds: string[];
  /** Offline engine used when every hosted model is unavailable. */
  fallbackModelId: string;
  /** When true the engine automatically falls through the plan on failure. */
  autoRoute: boolean;
}

export interface ExecutionStep {
  modelId: string;
  label: string;
  role: ModelRole;
  proxyProvider: ModelProxyProvider;
  apiModel?: string;
  chatCapable: boolean;
  multimodal: boolean;
  isFallback: boolean;
}

const STORAGE_KEY = 'olmera_ai_model_config_v1';
const SUPPORTING_IDS = listSupportingModels().map((m) => m.id);

export const DEFAULT_MODEL_CONFIGURATION: ModelConfiguration = {
  primaryModelId: PRIMARY_MEDICAL_MODEL_ID,
  supportingModelIds: [...SUPPORTING_IDS],
  fallbackModelId: FALLBACK_ENGINE_ID,
  autoRoute: true,
};

/**
 * Coerces arbitrary input into a valid configuration. Unknown ids are dropped
 * and the fallback is always forced to the offline engine so the assistant can
 * never end up without a safe, non-fabricated path.
 */
export function validateModelConfiguration(input: Partial<ModelConfiguration> | null | undefined): ModelConfiguration {
  const primary =
    input?.primaryModelId && isKnownModelId(input.primaryModelId) && input.primaryModelId !== FALLBACK_ENGINE_ID
      ? input.primaryModelId
      : PRIMARY_MEDICAL_MODEL_ID;

  const supporting = Array.isArray(input?.supportingModelIds)
    ? input!.supportingModelIds.filter((id) => isKnownModelId(id) && id !== primary && id !== FALLBACK_ENGINE_ID)
    : [...SUPPORTING_IDS];

  return {
    primaryModelId: primary,
    supportingModelIds: Array.from(new Set(supporting)),
    fallbackModelId: FALLBACK_ENGINE_ID,
    autoRoute: input?.autoRoute !== false,
  };
}

export function loadModelConfiguration(): ModelConfiguration {
  if (typeof localStorage === 'undefined') return DEFAULT_MODEL_CONFIGURATION;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_MODEL_CONFIGURATION;
    return validateModelConfiguration(JSON.parse(raw));
  } catch {
    return DEFAULT_MODEL_CONFIGURATION;
  }
}

function writeLocal(config: ModelConfiguration): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // storage unavailable — Firestore sync below remains best-effort
  }
}

/** Persists the configuration locally and (best-effort) to Firestore. */
export async function saveModelConfiguration(input: ModelConfiguration): Promise<ModelConfiguration> {
  const config = validateModelConfiguration(input);
  writeLocal(config);
  try {
    const uid = auth?.currentUser?.uid;
    if (uid && db) {
      await setDoc(doc(db, 'user_ai_preferences', uid), { ...config, updatedAt: new Date().toISOString() }, { merge: true });
    }
  } catch {
    // offline / rules — local cache is authoritative for this session
  }
  return config;
}

/** Hydrates the configuration from Firestore (falls back to the local cache). */
export async function syncModelConfiguration(): Promise<ModelConfiguration> {
  const local = loadModelConfiguration();
  try {
    const uid = auth?.currentUser?.uid;
    if (uid && db) {
      const snap = await getDoc(doc(db, 'user_ai_preferences', uid));
      if (snap.exists()) {
        const remote = validateModelConfiguration(snap.data() as Partial<ModelConfiguration>);
        writeLocal(remote);
        return remote;
      }
    }
  } catch {
    // ignore — local cache already returned
  }
  return local;
}

/**
 * Resolves the configuration into an ordered execution plan:
 * primary → enabled supporting chat-capable models → offline fallback.
 */
export function resolveExecutionPlan(config: ModelConfiguration): ExecutionStep[] {
  const steps: ExecutionStep[] = [];
  const push = (id: string, isFallback: boolean) => {
    const descriptor = getModelDescriptor(id);
    if (!descriptor || steps.some((s) => s.modelId === id)) return;
    steps.push({
      modelId: descriptor.id,
      label: descriptor.label,
      role: descriptor.role,
      proxyProvider: descriptor.proxyProvider,
      apiModel: descriptor.apiModel,
      chatCapable: descriptor.chatCapable,
      multimodal: descriptor.multimodal,
      isFallback,
    });
  };

  push(config.primaryModelId, false);
  for (const id of config.supportingModelIds) push(id, false);
  push(config.fallbackModelId, true);
  return steps;
}

/** Human-readable one-line summary for the UI. */
export function describeConfiguration(config: ModelConfiguration): string {
  const primary = getModelDescriptor(config.primaryModelId);
  const count = config.supportingModelIds.length;
  return `${primary?.label || config.primaryModelId} + ${count} supporting model${count === 1 ? '' : 's'}`;
}

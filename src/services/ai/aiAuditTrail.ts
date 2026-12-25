/**
 * Olmera Healthcare - AI Recommendation Audit Trail
 *
 * HIPAA § 164.312(b) audit controls for every AI-generated medical
 * recommendation. Raw clinical text (PHI) is never persisted in the audit
 * trail: only a SHA-256 digest plus a de-identified clinical summary is
 * written, so the trail is tamper-evident and reviewable without exposing
 * patient data.
 */

import { auditLogger, SecurityAuditEntry, SecurityAuditEventType } from '../auth/auditLogger';

export type AIUseCase =
  | 'triage_support'
  | 'medication_information'
  | 'general_health_advice'
  | 'symptom_analysis'
  | 'clinical_research';

export interface AIRecommendationAuditRecord {
  /** De-identified clinical summary / intent of the user query. */
  querySummary: string;
  /** SHA-256 digest of the raw user query (never the raw text). */
  queryHash: string;
  /** SHA-256 digest of the generated recommendation. */
  recommendationHash: string;
  useCase: AIUseCase;
  actorEmail: string;
  actorRole: string;
  provider: string;
  model: string;
  latencyMs: number;
  emergencyFlag: boolean;
  disclaimerShown: boolean;
  /** Optional clinical safety flags (e.g. low-confidence, blocked output). */
  safetyFlags?: string[];
}

export interface AIAuditEntry extends SecurityAuditEntry {
  ai: {
    useCase: AIUseCase;
    querySummary: string;
    queryHash: string;
    recommendationHash: string;
    provider: string;
    model: string;
    latencyMs: number;
    emergencyFlag: boolean;
    disclaimerShown: boolean;
    safetyFlags: string[];
  };
}

const STORAGE_KEY = 'olmera_ai_audit_trail_v1';
const MAX_LOCAL_ENTRIES = 200;

/**
 * Computes a SHA-256 hex digest. Uses WebCrypto where available and falls back
 * to a deterministic non-cryptographic digest for environments without it.
 */
export async function sha256Digest(input: string): Promise<string> {
  try {
    const cryptoObj = typeof window !== 'undefined' ? window.crypto : globalThis.crypto;
    if (cryptoObj?.subtle) {
      const bytes = new TextEncoder().encode(input);
      const hash = await cryptoObj.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fall through to deterministic digest
  }
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
    hash |= 0;
  }
  return `fallback-${Math.abs(hash).toString(16).padStart(8, '0')}`;
}

/**
 * Strips content that could identify a patient (names, numbers, emails) from a
 * short query summary before it is written to the immutable audit trail.
 */
export function deidentifySummary(text: string, maxLength = 160): string {
  const scrubbed = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]')
    .replace(/\b\d{1,3}\s*(?:years?|yrs?|y\/o)\b/gi, '[age]')
    .replace(/\s+/g, ' ')
    .trim();
  return scrubbed.slice(0, maxLength);
}

function readLocalTrail(): AIAuditEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AIAuditEntry[]) : [];
  } catch {
    return [];
  }
}

function writeLocalTrail(entries: AIAuditEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_LOCAL_ENTRIES)));
  } catch {
    // quota or privacy mode — the Firestore trail remains authoritative
  }
}

/**
 * Records a single AI-generated medical recommendation in the audit trail.
 * Returns the persisted audit entry.
 */
export async function logAIRecommendation(
  record: AIRecommendationAuditRecord
): Promise<AIAuditEntry> {
  const emergencyFlag = record.emergencyFlag;
  const eventType: SecurityAuditEventType = emergencyFlag
    ? 'AI_EMERGENCY_TRIAGE'
    : 'AI_RECOMMENDATION';

  const safetyFlags = record.safetyFlags || [];

  const baseEntry = await auditLogger.logEvent({
    eventType,
    status: emergencyFlag ? 'warning' : 'success',
    email: record.actorEmail,
    role: record.actorRole,
    details:
      `AI medical recommendation [${record.useCase}] via ${record.provider}/${record.model} | ` +
      `latency=${record.latencyMs}ms | disclaimer=${record.disclaimerShown ? 'shown' : 'missing'} | ` +
      `emergency=${emergencyFlag ? 'yes' : 'no'} | summary="${record.querySummary}" | ` +
      `queryHash=${record.queryHash} | recommendationHash=${record.recommendationHash}` +
      (safetyFlags.length ? ` | flags=${safetyFlags.join(',')}` : ''),
  });

  const entry: AIAuditEntry = {
    ...baseEntry,
    ai: {
      useCase: record.useCase,
      querySummary: record.querySummary,
      queryHash: record.queryHash,
      recommendationHash: record.recommendationHash,
      provider: record.provider,
      model: record.model,
      latencyMs: record.latencyMs,
      emergencyFlag,
      disclaimerShown: record.disclaimerShown,
      safetyFlags,
    },
  };

  const trail = readLocalTrail();
  writeLocalTrail([entry, ...trail]);

  return entry;
}

/**
 * Retrieves the most recent AI recommendation audit entries. Prefers the
 * Firestore trail and falls back to the local cache, mirroring the security
 * audit logger behaviour.
 */
export async function getRecentAIRecommendations(limitCount = 25): Promise<AIAuditEntry[]> {
  const remote = await auditLogger.getRecentLogs(200).catch(() => []);
  const aiEntries = remote
    .filter((e) => e.eventType === 'AI_RECOMMENDATION' || e.eventType === 'AI_EMERGENCY_TRIAGE')
    .map((e) => ({ ...e, ai: parseAIFromDetails(e) })) as AIAuditEntry[];

  if (aiEntries.length > 0) {
    return aiEntries.slice(0, limitCount);
  }
  return readLocalTrail().slice(0, limitCount);
}

/**
 * Reconstructs the structured AI fields from the persisted `details` string so
 * the trail remains queryable even when only the flat security entry survives.
 */
function parseAIFromDetails(entry: SecurityAuditEntry): AIAuditEntry['ai'] {
  const details = entry.details || '';
  const pick = (key: string): string => {
    const match = details.match(new RegExp(`${key}=([^|]+)`));
    return match ? match[1].trim() : '';
  };
  const useCaseMatch = details.match(/\[([a-z_]+)\]/i);
  const modelMatch = details.match(/via\s+([^/]+)\/([^\s|]+)/i);
  const summaryMatch = details.match(/summary="([^"]*)"/);

  return {
    useCase: (useCaseMatch?.[1] as AIUseCase) || 'general_health_advice',
    querySummary: summaryMatch?.[1] || '',
    queryHash: pick('queryHash'),
    recommendationHash: pick('recommendationHash'),
    provider: modelMatch?.[1] || 'nvidia',
    model: modelMatch?.[2] || 'unknown',
    latencyMs: Number(pick('latency').replace('ms', '')) || 0,
    emergencyFlag: /emergency=yes/i.test(details),
    disclaimerShown: /disclaimer=shown/i.test(details),
    safetyFlags: (() => {
      const flags = pick('flags');
      return flags ? flags.split(',').filter(Boolean) : [];
    })(),
  };
}

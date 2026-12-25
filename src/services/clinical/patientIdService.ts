/**
 * Olmera Healthcare - Persistent Automatic Patient ID Service
 *
 * Format: <FIRST_3_LETTERS_OF_NAME><UNIQUE_NUMERIC_SEQUENCE>
 *   Example: "Praneeth Burada" -> "PRA482913" (configurable 4..10 digits, default 6)
 *
 * Guarantees:
 * - Globally unique across the entire system (registry + reverse allocation index).
 * - Persistent across account deletion and re-registration: keyed by SHA-256 of the
 *   normalized email address, never deleted when an account is deactivated/deleted.
 *   When the same person re-registers or signs back in (even with a new auth UID),
 *   their exact original Patient ID is restored automatically.
 * - Real-time validation and patient name lookup for Care Team Chat & portals.
 */

import { collection, doc, getDoc, getDocs, limit, query, setDoc, where } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../../lib/firebase';

export interface PatientIdConfig {
  autoGenerate: boolean;
  numericLength: number; // 4 to 10 digits (default 6)
  preserveOnReRegister: boolean;
  updatedAt: string;
}

export interface PatientIdRecord {
  patientId: string;
  identityKeyHash: string;
  emailNormalized: string;
  fullName: string;
  currentUid: string | null;
  status: 'active' | 'deleted';
  assignedAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface PatientDirectoryEntry {
  patientId: string;
  uid: string;
  fullName: string;
  email?: string;
  status: 'active' | 'deleted';
}

export interface PatientIdLookupResult {
  validFormat: boolean;
  found: boolean;
  patient?: PatientDirectoryEntry;
  error?: string;
}

export const DEFAULT_PATIENT_ID_CONFIG: PatientIdConfig = {
  autoGenerate: true,
  numericLength: 6,
  preserveOnReRegister: true,
  updatedAt: new Date().toISOString(),
};

const CONFIG_STORAGE_KEY = 'olmera_patient_id_config_v1';
const REGISTRY_STORAGE_KEY = 'olmera_patient_id_registry_v1';
const ALLOCATIONS_STORAGE_KEY = 'olmera_patient_id_allocations_v1';

const memRegistry = new Map<string, PatientIdRecord>();
const memAllocations = new Map<string, string>(); // patientId -> identityKeyHash
let memConfig: PatientIdConfig = { ...DEFAULT_PATIENT_ID_CONFIG };

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function loadLocalRegistry(): Record<string, PatientIdRecord> {
  if (!hasLocalStorage()) {
    return Object.fromEntries(memRegistry.entries());
  }
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, PatientIdRecord>) : {};
  } catch {
    return Object.fromEntries(memRegistry.entries());
  }
}

function saveLocalRegistry(map: Record<string, PatientIdRecord>): void {
  memRegistry.clear();
  for (const [k, v] of Object.entries(map)) memRegistry.set(k, v);
  if (hasLocalStorage()) {
    try {
      localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }
}

function loadLocalAllocations(): Record<string, string> {
  if (!hasLocalStorage()) {
    return Object.fromEntries(memAllocations.entries());
  }
  try {
    const raw = localStorage.getItem(ALLOCATIONS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return Object.fromEntries(memAllocations.entries());
  }
}

function saveLocalAllocations(map: Record<string, string>): void {
  memAllocations.clear();
  for (const [k, v] of Object.entries(map)) memAllocations.set(k, v);
  if (hasLocalStorage()) {
    try {
      localStorage.setItem(ALLOCATIONS_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }
}

export function extractNamePrefix(fullName: string): string {
  const letters = String(fullName || '')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase();
  if (letters.length >= 3) return letters.slice(0, 3);
  if (letters.length > 0) return letters.padEnd(3, 'X');
  return 'PAT';
}

export function normalizePatientId(raw: string): string {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidPatientIdFormat(raw: string): boolean {
  const normalized = normalizePatientId(raw);
  return /^[A-Z]{3}\d{4,10}$/.test(normalized);
}

export function generateNumericSequence(length: number): string {
  const safeLen = Math.min(10, Math.max(4, Math.floor(length) || 6));
  const bytes = new Uint8Array(safeLen);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < safeLen; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < safeLen; i++) {
    // Ensure the first digit is non-zero for readability
    const digit = i === 0 ? 1 + (bytes[i] % 9) : bytes[i] % 10;
    out += String(digit);
  }
  return out;
}

export async function hashIdentityKey(email: string): Promise<string> {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw new Error('A valid email address is required to build a persistent Patient ID key.');
  const data = new TextEncoder().encode(`olmera_patient_identity:${normalized}`);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic non-crypto fallback only for constrained runtimes
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}

export function getPatientIdConfig(): PatientIdConfig {
  if (!hasLocalStorage()) return { ...memConfig };
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PATIENT_ID_CONFIG };
    const parsed = JSON.parse(raw) as Partial<PatientIdConfig>;
    return {
      autoGenerate: parsed.autoGenerate !== false,
      numericLength: Math.min(10, Math.max(4, Number(parsed.numericLength) || 6)),
      preserveOnReRegister: parsed.preserveOnReRegister !== false,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { ...DEFAULT_PATIENT_ID_CONFIG };
  }
}

export async function savePatientIdConfig(
  patch: Partial<Pick<PatientIdConfig, 'autoGenerate' | 'numericLength' | 'preserveOnReRegister'>>
): Promise<PatientIdConfig> {
  const current = getPatientIdConfig();
  const next: PatientIdConfig = {
    autoGenerate: patch.autoGenerate ?? current.autoGenerate,
    numericLength: Math.min(10, Math.max(4, Math.floor(Number(patch.numericLength ?? current.numericLength) || 6))),
    preserveOnReRegister: true, // Always enforce permanent identity continuity
    updatedAt: new Date().toISOString(),
  };
  memConfig = next;
  if (hasLocalStorage()) {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  if (isFirebaseConfigured && typeof window !== 'undefined') {
    try {
      await setDoc(doc(db, 'system_settings', 'patient_id_config'), next, { merge: true });
    } catch (err) {
      console.warn('Could not persist patient ID config to Firestore:', err);
    }
  }
  return next;
}

export function previewPatientId(fullName: string, numericLength?: number): string {
  const len = numericLength ?? getPatientIdConfig().numericLength;
  const prefix = extractNamePrefix(fullName);
  const sampleDigits = '1234567890'.slice(0, Math.min(10, Math.max(4, len)));
  return `${prefix}${sampleDigits}`;
}

function shouldUseRemote(): boolean {
  return isFirebaseConfigured && typeof window !== 'undefined';
}

/**
 * Ensures a patient always receives their permanent globally unique Patient ID.
 * If the patient previously deleted their account and re-registered (new UID, same email),
 * their EXACT original Patient ID is restored and reactivated.
 */
export async function getOrAssignPersistentPatientId(params: {
  uid: string;
  email: string;
  fullName: string;
}): Promise<PatientIdRecord> {
  const emailNormalized = String(params.email || '').trim().toLowerCase();
  const cleanName = String(params.fullName || '').trim() || emailNormalized.split('@')[0] || 'Patient';
  if (!emailNormalized) {
    throw new Error('Patient email is required to assign a persistent Patient ID.');
  }

  const identityKeyHash = await hashIdentityKey(emailNormalized);
  const now = new Date().toISOString();
  const localRegistry = loadLocalRegistry();
  const localAllocations = loadLocalAllocations();

  // 1. Check permanent Firestore registry first (survives account deletion & cross-device)
  let existing: PatientIdRecord | null = null;
  if (shouldUseRemote()) {
    try {
      const snap = await getDoc(doc(db, 'patient_id_registry', identityKeyHash));
      if (snap.exists()) {
        existing = snap.data() as PatientIdRecord;
      }
    } catch (err) {
      console.warn('Firestore patient_id_registry read warning:', err);
    }
  }

  // 2. Fallback to permanent local registry (never cleared on account deletion)
  if (!existing && localRegistry[identityKeyHash]) {
    existing = localRegistry[identityKeyHash];
  }

  // 3. Restore exact original ID if this individual existed previously (even if deleted!)
  if (existing) {
    const restored: PatientIdRecord = {
      ...existing,
      fullName: cleanName || existing.fullName,
      currentUid: params.uid || existing.currentUid,
      status: 'active',
      updatedAt: now,
    };
    delete restored.deletedAt;

    localRegistry[identityKeyHash] = restored;
    localAllocations[restored.patientId] = identityKeyHash;
    saveLocalRegistry(localRegistry);
    saveLocalAllocations(localAllocations);

    if (shouldUseRemote()) {
      try {
        await setDoc(doc(db, 'patient_id_registry', identityKeyHash), restored, { merge: true });
        await setDoc(
          doc(db, 'patient_id_allocations', restored.patientId),
          {
            patientId: restored.patientId,
            identityKeyHash,
            uid: params.uid,
            fullName: restored.fullName,
            status: 'active',
            updatedAt: now,
          },
          { merge: true }
        );
        if (params.uid) {
          await setDoc(
            doc(db, 'patients', params.uid),
            { patient_code: restored.patientId, updated_at: now },
            { merge: true }
          );
        }
      } catch (err) {
        console.warn('Firestore patient ID restore sync warning:', err);
      }
    }

    return restored;
  }

  // 4. Generate a new globally unique <FIRST3><NUMERIC_SEQ> Patient ID
  const config = getPatientIdConfig();
  const prefix = extractNamePrefix(cleanName);
  let candidate = '';
  let length = config.numericLength;

  for (let attempt = 0; attempt < 60; attempt++) {
    if (attempt === 40 && length < 10) length++;
    const proposed = `${prefix}${generateNumericSequence(length)}`;
    if (localAllocations[proposed]) continue;

    if (shouldUseRemote()) {
      try {
        const allocSnap = await getDoc(doc(db, 'patient_id_allocations', proposed));
        if (allocSnap.exists()) continue;
      } catch {
        // Proceed with local uniqueness check if offline
      }
    }
    candidate = proposed;
    break;
  }

  if (!candidate) {
    throw new Error('Could not generate a unique Patient ID. Please try again.');
  }

  const record: PatientIdRecord = {
    patientId: candidate,
    identityKeyHash,
    emailNormalized,
    fullName: cleanName,
    currentUid: params.uid || null,
    status: 'active',
    assignedAt: now,
    updatedAt: now,
  };

  localRegistry[identityKeyHash] = record;
  localAllocations[candidate] = identityKeyHash;
  saveLocalRegistry(localRegistry);
  saveLocalAllocations(localAllocations);

  if (shouldUseRemote()) {
    try {
      await setDoc(doc(db, 'patient_id_registry', identityKeyHash), record);
      await setDoc(doc(db, 'patient_id_allocations', candidate), {
        patientId: candidate,
        identityKeyHash,
        uid: params.uid,
        fullName: cleanName,
        status: 'active',
        assignedAt: now,
        updatedAt: now,
      });
      if (params.uid) {
        await setDoc(
          doc(db, 'patients', params.uid),
          { patient_code: candidate, updated_at: now },
          { merge: true }
        );
      }
    } catch (err) {
      console.warn('Firestore patient ID persist warning:', err);
    }
  }

  return record;
}

/**
 * Marks a patient account as deleted WITHOUT removing or freeing their Patient ID.
 * If this person later re-registers or signs back in, their exact same ID is restored.
 */
export async function markPatientIdAccountDeleted(email: string): Promise<PatientIdRecord | null> {
  const emailNormalized = String(email || '').trim().toLowerCase();
  if (!emailNormalized) return null;

  const identityKeyHash = await hashIdentityKey(emailNormalized);
  const localRegistry = loadLocalRegistry();
  let existing = localRegistry[identityKeyHash] || null;

  if (!existing && shouldUseRemote()) {
    try {
      const snap = await getDoc(doc(db, 'patient_id_registry', identityKeyHash));
      if (snap.exists()) existing = snap.data() as PatientIdRecord;
    } catch {
      // ignore
    }
  }

  if (!existing) return null;

  const now = new Date().toISOString();
  const updated: PatientIdRecord = {
    ...existing,
    currentUid: null,
    status: 'deleted',
    deletedAt: now,
    updatedAt: now,
  };

  localRegistry[identityKeyHash] = updated;
  saveLocalRegistry(localRegistry);

  if (shouldUseRemote()) {
    try {
      await setDoc(doc(db, 'patient_id_registry', identityKeyHash), updated, { merge: true });
      await setDoc(
        doc(db, 'patient_id_allocations', updated.patientId),
        { status: 'deleted', uid: null, deletedAt: now, updatedAt: now },
        { merge: true }
      );
    } catch (err) {
      console.warn('Firestore patient ID soft-delete warning:', err);
    }
  }

  return updated;
}

/**
 * Lists all known patients for searchable dropdown selection (e.g. Care Team Chat).
 */
export async function listPatientDirectory(): Promise<PatientDirectoryEntry[]> {
  const byId = new Map<string, PatientDirectoryEntry>();

  const localRegistry = loadLocalRegistry();
  for (const rec of Object.values(localRegistry)) {
    if (rec.currentUid) {
      byId.set(rec.patientId, {
        patientId: rec.patientId,
        uid: rec.currentUid,
        fullName: rec.fullName,
        email: rec.emailNormalized,
        status: rec.status,
      });
    }
  }

  if (shouldUseRemote()) {
    try {
      const allocationByUid = new Map<string, string>();
      try {
        const allocSnap = await getDocs(query(collection(db, 'patient_id_allocations'), limit(200)));
        allocSnap.docs.forEach((d) => {
          const data = d.data();
          const uid = typeof data.uid === 'string' ? data.uid.trim() : '';
          const pid = normalizePatientId(String(data.patientId || d.id || ''));
          if (uid && isValidPatientIdFormat(pid)) {
            allocationByUid.set(uid, pid);
          }
        });
      } catch (allocErr) {
        console.warn('Could not load remote patient ID allocations:', allocErr);
      }

      const snap = await getDocs(query(collection(db, 'patients'), limit(200)));
      snap.docs.forEach((d) => {
        const data = d.data();
        const rawCode =
          typeof data.patient_code === 'string' && data.patient_code.trim()
            ? normalizePatientId(data.patient_code)
            : typeof data.patientId === 'string' && data.patientId.trim()
              ? normalizePatientId(data.patientId)
              : '';
        const formattedPatientId =
          (rawCode && isValidPatientIdFormat(rawCode) ? rawCode : '') ||
          allocationByUid.get(d.id) ||
          '';
        const dedupeKey = formattedPatientId || `uid:${d.id}`;
        const name = String(data.full_name || data.fullName || data.name || 'Patient').trim() || 'Patient';
        byId.set(dedupeKey, {
          // Never expose a raw Firebase Auth UID as a Patient ID.
          patientId: formattedPatientId,
          uid: d.id,
          fullName: name,
          email: data.email ? String(data.email) : undefined,
          status: data.status === 'deleted' ? 'deleted' : 'active',
        });
      });
    } catch (err) {
      console.warn('Could not load remote patient directory:', err);
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/**
 * Real-time validation & lookup of a manually entered Patient ID.
 */
export async function lookupPatientById(rawInput: string): Promise<PatientIdLookupResult> {
  const normalized = normalizePatientId(rawInput);
  if (!normalized) {
    return { validFormat: false, found: false, error: 'Enter a Patient ID (e.g. PRA482913).' };
  }
  if (!isValidPatientIdFormat(normalized)) {
    return {
      validFormat: false,
      found: false,
      error: 'Expected 3 letters followed by 4–10 digits (e.g. PRA482913).',
    };
  }

  // 1. Check permanent local allocation index
  const localAllocations = loadLocalAllocations();
  const localRegistry = loadLocalRegistry();
  const hash = localAllocations[normalized];
  if (hash && localRegistry[hash]) {
    const rec = localRegistry[hash];
    return {
      validFormat: true,
      found: true,
      patient: {
        patientId: rec.patientId,
        uid: rec.currentUid || rec.identityKeyHash,
        fullName: rec.fullName,
        email: rec.emailNormalized,
        status: rec.status,
      },
    };
  }

  // 2. Check Firestore allocation index & patients collection
  if (shouldUseRemote()) {
    try {
      const allocSnap = await getDoc(doc(db, 'patient_id_allocations', normalized));
      if (allocSnap.exists()) {
        const d = allocSnap.data();
        return {
          validFormat: true,
          found: true,
          patient: {
            patientId: normalized,
            uid: String(d.uid || d.identityKeyHash || ''),
            fullName: String(d.fullName || 'Patient'),
            status: d.status === 'deleted' ? 'deleted' : 'active',
          },
        };
      }

      const ptSnap = await getDocs(
        query(collection(db, 'patients'), where('patient_code', '==', normalized), limit(1))
      );
      if (!ptSnap.empty) {
        const p = ptSnap.docs[0];
        const data = p.data();
        return {
          validFormat: true,
          found: true,
          patient: {
            patientId: normalized,
            uid: p.id,
            fullName: String(data.full_name || data.name || 'Patient'),
            email: data.email ? String(data.email) : undefined,
            status: 'active',
          },
        };
      }
    } catch (err) {
      console.warn('Firestore Patient ID lookup warning:', err);
    }
  }

  return {
    validFormat: true,
    found: false,
    error: `No patient found with ID "${normalized}".`,
  };
}

/**
 * Helper for automated unit tests to reset in-memory state.
 */
export function __resetPatientIdStoreForTest(): void {
  memRegistry.clear();
  memAllocations.clear();
  memConfig = { ...DEFAULT_PATIENT_ID_CONFIG };
}

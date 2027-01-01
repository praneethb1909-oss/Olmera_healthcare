/**
 * Olmera Healthcare - Master Admin Command & Credits Management Service
 *
 * Restricted exclusively to Master Admin (super_admin) users.
 * Provides:
 * - Credits Management (balances, allocations, usage tracking, history)
 * - Centralized Monitoring & Full CRUD for Patients, Doctors, and Hospitals
 * - Strict input validation, XSS sanitization, RBAC enforcement, and audit logging
 */

import { auditLogger } from '../auth/auditLogger';
import { HospitalAdminRole, hasHospitalPermission } from '../auth/rbac';
import { doctorManagementService } from '../clinical/doctorManagementService';
import { DoctorSlotWindow } from '../clinical/slotManagement';
import { e2eeService } from '../security/e2eeService';
import {
  sanitizePlainText,
  validateEmailAddress,
  hashPasswordPBKDF2,
  verifyPasswordPBKDF2,
} from '../security/securityControls';
import { validateHospitalPassword } from '../auth/passwordPolicy';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { collection, doc, getDoc, getDocs, setDoc, deleteDoc, query, where, limit } from 'firebase/firestore';

export interface MasterAdminActor {
  staffId: string;
  email: string;
  fullName: string;
  role: HospitalAdminRole | string;
}

export interface SpecialityCount {
  name: string;
  count: number;
  label: string;
}

export interface HospitalDoctorCount {
  hospital: MasterHospitalRecord;
  doctorCount: number;
  label: string;
}

export const MASTER_SYNC_EVENT = 'olmera:master-sync';
const MASTER_SYNC_CHANNEL = 'olmera_master_admin_sync';

export interface CreditSummary {
  availableCredits: number;
  totalAllocatedCredits: number;
  totalUsedCredits: number;
  lastUpdatedAt: string;
}

export interface CreditTransaction {
  id: string;
  type: 'allocation' | 'usage';
  amount: number;
  balanceAfter: number;
  recipientOrTarget: string;
  purpose: string;
  performedBy: string;
  timestamp: string;
}

export interface MasterPatientRecord {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  age: number;
  gender: 'Male' | 'Female' | 'Other';
  bloodGroup: string;
  city: string;
  status: 'active' | 'inactive';
  registeredAt: string;
  updatedAt: string;
}

export interface DoctorDocumentItem {
  name: string;
  type: string;
  uploadedAt: string;
}

export interface DoctorStatusHistoryEntry {
  id: string;
  fromStatus: string;
  toStatus: string;
  actorEmail: string;
  actorRole: string;
  notes?: string;
  timestamp: string;
}

export interface DoctorNotificationRecord {
  id: string;
  doctorId: string;
  toEmail: string;
  subject: string;
  body: string;
  status: 'sent';
  sentAt: string;
}

export interface MasterDoctorRecord {
  id: string;
  user_id?: string;
  fullName: string;
  email: string;
  phone: string;
  department?: string;
  specialization: string;
  qualification: string;
  experienceYears: number;
  hospitalName: string;
  isCustomHospital?: boolean;
  customHospitalName?: string;
  hierarchyRole: 'senior_consultant' | 'junior_resident';
  assignedSeniorDoctorId?: string;
  assignedSeniorDoctorName?: string;
  status: 'active' | 'pending_approval' | 'rejected' | 'deactivated';
  licenseNumber?: string;
  uploadedDocuments?: DoctorDocumentItem[];
  requestedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  isDeleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
  statusHistory?: DoctorStatusHistoryEntry[];
  available_days?: string[];
  available_hours_start?: string;
  available_hours_end?: string;
  slot_duration_minutes?: number;
  slot_windows?: DoctorSlotWindow[];
  createdAt: string;
  updatedAt: string;
}

export interface CareTeamDoctorEntry {
  uid: string;
  docId: string;
  name: string;
  email: string;
  role: 'senior_consultant' | 'junior_resident';
  specialization: string;
  department: string;
  hospitalName: string;
  assignedSeniorDoctorId?: string;
  assignedSeniorDoctorName?: string;
}

export interface CareTeamDoctorDirectory {
  seniors: CareTeamDoctorEntry[];
  juniors: CareTeamDoctorEntry[];
  juniorsBySeniorId: Record<string, CareTeamDoctorEntry[]>;
  namesById: Record<string, string>;
}

const VALID_DOCTOR_STATUSES = new Set<MasterDoctorRecord['status']>([
  'active',
  'pending_approval',
  'rejected',
  'deactivated',
]);

/** Returns true for legacy seed-script doctor IDs (e.g. `doc-1`, `doc-12`). */
export function isLegacySeedDoctorId(docId: string): boolean {
  return /^doc-\d+$/i.test(String(docId || '').trim());
}

/**
 * Strictly parses an explicitly stored doctor role.
 * Returns `null` when missing or unrecognized instead of assuming Senior Doctor.
 */
export function normalizeExplicitDoctorRole(
  raw: unknown
): 'senior_consultant' | 'junior_resident' | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'senior_consultant' || clean === 'senior' || clean === 'senior_doctor') {
    return 'senior_consultant';
  }
  if (clean === 'junior_resident' || clean === 'junior' || clean === 'junior_doctor') {
    return 'junior_resident';
  }
  return null;
}

/**
 * Verifies a Firestore `doctors` document represents an actual registered doctor
 * managed via Master Data (excluding legacy seed entries).
 */
export function isVerifiedMasterDoctorDoc(docId: string, data: Record<string, unknown>): boolean {
  if (!docId || isLegacySeedDoctorId(docId)) return false;
  const role = normalizeExplicitDoctorRole(data.hierarchyRole);
  const statusRaw = String(data.status || '').trim().toLowerCase();
  const hasExplicitStatus = VALID_DOCTOR_STATUSES.has(statusRaw as MasterDoctorRecord['status']);
  return Boolean(role || hasExplicitStatus);
}

/**
 * Builds the Care Team Chat doctor directory exclusively from verified, active,
 * non-deleted database records with explicit roles. Never fabricates entries.
 */
export function buildCareTeamDoctorDirectory(
  rawDocs: Array<Record<string, unknown> & { id: string }>
): CareTeamDoctorDirectory {
  const seniors: CareTeamDoctorEntry[] = [];
  const juniors: CareTeamDoctorEntry[] = [];
  const namesById: Record<string, string> = {};
  const seen = new Set<string>();

  for (const data of rawDocs) {
    const docId = String(data.id || '').trim();
    if (!docId || isLegacySeedDoctorId(docId)) continue;
    if (data.isDeleted === true) continue;

    const status = String(data.status || '').trim().toLowerCase();
    if (status !== 'active') continue;

    const role = normalizeExplicitDoctorRole(data.hierarchyRole);
    if (!role) continue;

    const uid = String(data.user_id || data.userId || docId).trim();
    if (!uid) continue;

    const dedupeKey = String(data.email || '').trim().toLowerCase() || uid.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const resolvedName = [
      data.fullName,
      data.full_name,
      data.name,
      data.displayName,
    ].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
    const name = resolvedName ? resolvedName.trim() : '';
    if (!name) continue;

    const specialization = String(data.specialization || data.specialty || data.department || '').trim();
    const department = String(data.department || specialization).trim();
    const hospitalName = String(data.hospitalName || data.hospital_name || '').trim();
    const assignedSeniorDoctorId = String(data.assignedSeniorDoctorId || '').trim() || undefined;
    const assignedSeniorDoctorName = String(data.assignedSeniorDoctorName || '').trim() || undefined;

    namesById[uid] = name;
    namesById[docId] = name;

    const entry: CareTeamDoctorEntry = {
      uid,
      docId,
      name,
      email: String(data.email || '').trim().toLowerCase(),
      role,
      specialization: specialization || 'General',
      department: department || specialization || 'General',
      hospitalName,
      ...(role === 'junior_resident' && assignedSeniorDoctorId
        ? { assignedSeniorDoctorId, assignedSeniorDoctorName }
        : {}),
    };

    if (role === 'senior_consultant') {
      seniors.push(entry);
    } else {
      juniors.push(entry);
    }
  }

  seniors.sort((a, b) => a.name.localeCompare(b.name));
  juniors.sort((a, b) => a.name.localeCompare(b.name));

  const juniorsBySeniorId: Record<string, CareTeamDoctorEntry[]> = {};
  for (const sr of seniors) {
    juniorsBySeniorId[sr.uid] = [];
  }
  for (const jr of juniors) {
    if (!jr.assignedSeniorDoctorId) continue;
    const matchedSenior = seniors.find(
      (sr) => sr.uid === jr.assignedSeniorDoctorId || sr.docId === jr.assignedSeniorDoctorId
    );
    if (matchedSenior) {
      juniorsBySeniorId[matchedSenior.uid].push(jr);
    }
  }

  return { seniors, juniors, juniorsBySeniorId, namesById };
}

export interface MasterHospitalRecord {
  id: string;
  name: string;
  city: string;
  code: string;
  totalBeds: number;
  icuBeds: number;
  contactEmail: string;
  status: 'operational' | 'maintenance';
  createdAt: string;
  updatedAt: string;
}

const CREDITS_SUMMARY_KEY = 'olmera_master_credits_summary_v1';
const CREDITS_HISTORY_KEY = 'olmera_master_credits_history_v1';
const PATIENTS_KEY = 'olmera_master_patients_v1';
const DOCTORS_KEY = 'olmera_master_doctors_v1';
const DOCTORS_ENC_KEY = 'olmera_master_doctors_enc_v1';
const USER_PASSWORDS_KEY = 'olmera_user_passwords_v1';

export interface ManagedUserPasswordRecord {
  accountId: string;
  email: string;
  fullName: string;
  accountType: 'patient' | 'doctor';
  passwordHash: string;
  passwordSalt: string;
  mustChangePassword: boolean;
  resetToken?: string;
  resetTokenExpiresAt?: string;
  updatedAt: string;
  updatedBy: string;
}
const DOCTOR_NOTIFICATIONS_KEY = 'olmera_doctor_notifications_v1';
const HOSPITALS_KEY = 'olmera_master_hospitals_v1';

const DEFAULT_CREDITS_SUMMARY: CreditSummary = {
  availableCredits: 125000,
  totalAllocatedCredits: 185000,
  totalUsedCredits: 60000,
  lastUpdatedAt: '2026-11-25T09:00:00.000Z',
};

const DEFAULT_CREDIT_HISTORY: CreditTransaction[] = [
  {
    id: 'crd-1001',
    type: 'allocation',
    amount: 100000,
    balanceAfter: 160000,
    recipientOrTarget: 'Olmera Institute of Medical Sciences (OIMS)',
    purpose: 'Q4 Clinical AI Diagnostics & Telehealth Credit Pool',
    performedBy: 'praneethburada@gmail.com',
    timestamp: '2026-11-18T10:30:00.000Z',
  },
  {
    id: 'crd-1002',
    type: 'usage',
    amount: 22500,
    balanceAfter: 137500,
    recipientOrTarget: 'Diagnostic Lab OCR & Triage Engine',
    purpose: 'Batch prescription OCR & automated lab biomarker extraction (1,500 scans)',
    performedBy: 'system@olmera.health',
    timestamp: '2026-11-21T14:15:00.000Z',
  },
  {
    id: 'crd-1003',
    type: 'usage',
    amount: 12500,
    balanceAfter: 125000,
    recipientOrTarget: 'Olmera Center for Health',
    purpose: 'Emergency ambulance dispatch & tele-triage routing quota',
    performedBy: 'system@olmera.health',
    timestamp: '2026-11-24T17:40:00.000Z',
  },
];

const DEFAULT_PATIENTS: MasterPatientRecord[] = [
  {
    id: 'pt-101',
    fullName: 'Venkata Satyanarayana',
    email: 'venkata.s@example.com',
    phone: '+91 98480 11223',
    age: 54,
    gender: 'Male',
    bloodGroup: 'O+',
    city: 'Primary Campus',
    status: 'active',
    registeredAt: '2026-04-12T09:00:00.000Z',
    updatedAt: '2026-11-20T11:30:00.000Z',
  },
  {
    id: 'pt-102',
    fullName: 'Ananya Rao',
    email: 'ananya.rao@example.com',
    phone: '+91 98491 44556',
    age: 32,
    gender: 'Female',
    bloodGroup: 'A+',
    city: 'Metro Campus',
    status: 'active',
    registeredAt: '2026-06-05T10:20:00.000Z',
    updatedAt: '2026-11-22T16:10:00.000Z',
  },
  {
    id: 'pt-103',
    fullName: 'K. Murali Krishna',
    email: 'murali.k@example.com',
    phone: '+91 97012 77889',
    age: 61,
    gender: 'Male',
    bloodGroup: 'B+',
    city: 'Central Campus',
    status: 'active',
    registeredAt: '2026-08-19T14:45:00.000Z',
    updatedAt: '2026-11-23T08:50:00.000Z',
  },
];

const DEFAULT_HOSPITALS: MasterHospitalRecord[] = [
  {
    id: 'hosp-1',
    name: 'Olmera Center for Health',
    city: 'Primary Campus',
    code: 'OCH-01',
    totalBeds: 150,
    icuBeds: 28,
    contactEmail: 'center@olmera.health',
    status: 'operational',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
  },
  {
    id: 'hosp-2',
    name: 'Olmera Institute of Medical Sciences',
    city: 'Metro Campus',
    code: 'OIMS-02',
    totalBeds: 350,
    icuBeds: 64,
    contactEmail: 'institute@olmera.health',
    status: 'operational',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
  },
  {
    id: 'hosp-3',
    name: 'Olmera Care Hospital',
    city: 'Central Campus',
    code: 'OCH-03',
    totalBeds: 200,
    icuBeds: 36,
    contactEmail: 'care@olmera.health',
    status: 'operational',
    createdAt: '2025-02-15T00:00:00.000Z',
    updatedAt: '2026-11-19T12:00:00.000Z',
  },
  {
    id: 'hosp-4',
    name: 'Olmera Specialty Institute',
    city: 'Specialty Campus',
    code: 'OSI-04',
    totalBeds: 300,
    icuBeds: 52,
    contactEmail: 'specialty@olmera.health',
    status: 'operational',
    createdAt: '2025-03-10T00:00:00.000Z',
    updatedAt: '2026-11-20T09:00:00.000Z',
  },
];

const memoryAdminStore = new Map<string, unknown>();
const masterListeners = new Set<() => void>();
let syncChannel: BroadcastChannel | null = null;

if (typeof window !== 'undefined') {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      syncChannel = new BroadcastChannel(MASTER_SYNC_CHANNEL);
      syncChannel.onmessage = (event) => {
        if (event?.data?.key && event?.data?.payload !== undefined) {
          memoryAdminStore.set(event.data.key, cloneValue(event.data.payload));
        }
        masterListeners.forEach((cb) => {
          try { cb(); } catch { /* ignore listener errors */ }
        });
      };
    } catch {
      syncChannel = null;
    }
  }
}

function notifyMasterListeners(key?: string, payload?: unknown): void {
  masterListeners.forEach((cb) => {
    try { cb(); } catch { /* ignore listener errors */ }
  });
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(MASTER_SYNC_EVENT, { detail: { key } }));
    } catch { /* ignore */ }
  }
  if (syncChannel && key) {
    try {
      syncChannel.postMessage({ key, payload: cloneValue(payload) });
    } catch { /* ignore */ }
  }
}

export function buildDefaultDoctorSlotWindows(
  hospitalName: string,
  durationMinutes = 20
): DoctorSlotWindow[] {
  const safeDuration = Number.isFinite(Number(durationMinutes)) ? Math.max(5, Math.min(120, Number(durationMinutes))) : 20;
  const facility = (hospitalName || 'Olmera Center for Health').trim();
  return [
    {
      id: 'default-in-person',
      slotType: 'In-person',
      startTime: '09:00',
      endTime: '13:00',
      durationMinutes: safeDuration,
      locationName: facility,
    },
    {
      id: 'default-tele',
      slotType: 'Tele-consultation',
      startTime: '17:00',
      endTime: '20:00',
      durationMinutes: safeDuration,
      locationName: 'Tele-consultation (Remote PSTN / Video)',
    },
  ];
}

function normalizeDoctorRecord(item: MasterDoctorRecord): MasterDoctorRecord {
  const legacy = item as unknown as Record<string, any>;
  const specialization = item.specialization || legacy.specialty || item.department || '';
  const hospitalName = item.hospitalName || legacy.hospital_name || '';
  const duration = Number.isFinite(Number(item.slot_duration_minutes)) ? Number(item.slot_duration_minutes) : 20;
  const availableDays =
    Array.isArray(item.available_days) && item.available_days.length > 0
      ? item.available_days
      : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const slotWindows =
    Array.isArray(item.slot_windows) && item.slot_windows.length > 0
      ? item.slot_windows
      : buildDefaultDoctorSlotWindows(hospitalName || 'Olmera Network Facility', duration);
  const explicitRole = normalizeExplicitDoctorRole(item.hierarchyRole);
  const rawStatus = String(item.status || '').trim().toLowerCase();
  const explicitStatus = VALID_DOCTOR_STATUSES.has(rawStatus as MasterDoctorRecord['status'])
    ? (rawStatus as MasterDoctorRecord['status'])
    : item.status;
  return {
    ...item,
    fullName: item.fullName || legacy.name || 'Specialist',
    email: item.email || '',
    phone: item.phone || '',
    department: item.department || specialization,
    specialization,
    qualification: item.qualification || legacy.education || '',
    experienceYears: Number.isFinite(Number(item.experienceYears)) ? Number(item.experienceYears) : 0,
    hospitalName,
    hierarchyRole: (explicitRole ?? ('' as MasterDoctorRecord['hierarchyRole'])),
    status: explicitStatus,
    available_days: availableDays,
    available_hours_start: item.available_hours_start || '09:00',
    available_hours_end: item.available_hours_end || '17:00',
    slot_duration_minutes: duration,
    slot_windows: slotWindows,
  };
}

function deduplicateDoctors(list: MasterDoctorRecord[]): MasterDoctorRecord[] {
  const seen = new Set<string>();
  const result: MasterDoctorRecord[] = [];
  for (const rawItem of list) {
    if (!rawItem) continue;
    const item = normalizeDoctorRecord(rawItem);
    const emailKey = (item.email || '').trim().toLowerCase();
    const idKey = (item.id || '').trim().toLowerCase();
    const key = emailKey || idKey;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function deduplicateHospitals(list: MasterHospitalRecord[]): MasterHospitalRecord[] {
  const seen = new Set<string>();
  const result: MasterHospitalRecord[] = [];
  for (const item of list) {
    const codeKey = (item.code || '').trim().toLowerCase();
    const nameKey = (item.name || '').trim().toLowerCase();
    const key = nameKey || codeKey || item.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readStore<T>(key: string, fallback: T): T {
  if (memoryAdminStore.has(key)) {
    return cloneValue(memoryAdminStore.get(key) as T);
  }
  const cloned = cloneValue(fallback);
  memoryAdminStore.set(key, cloned);
  return cloneValue(cloned);
}

function writeStore<T>(key: string, value: T): void {
  const cloned = cloneValue(value);
  memoryAdminStore.set(key, cloned);
  if (key === DOCTORS_KEY && typeof localStorage !== 'undefined' && typeof crypto !== 'undefined' && crypto.subtle) {
    e2eeService
      .encryptWithPassphrase(JSON.stringify(value), 'olmera-master-admin-vault-v1')
      .then((envelope) => {
        localStorage.setItem(DOCTORS_ENC_KEY, JSON.stringify(envelope));
      })
      .catch(() => {});
  }
  notifyMasterListeners(key, cloned);
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        cleaned[k] = stripUndefined(v);
      }
    }
    return cleaned as T;
  }
  return value;
}

async function persistFirestoreDoc(collectionName: string, docId: string, data: Record<string, any>): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await setDoc(doc(db, collectionName, docId), stripUndefined(data), { merge: true });
  } catch (e) {
    console.warn(`Firestore write skipped (${collectionName}/${docId}):`, e);
  }
}

async function deleteFirestoreDoc(collectionName: string, docId: string): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await deleteDoc(doc(db, collectionName, docId));
  } catch (e) {
    console.warn(`Firestore delete skipped (${collectionName}/${docId}):`, e);
  }
}

export class MasterAdminService {
  /**
   * Kick off a background Firestore sync immediately so callers always get
   * the latest authoritative data rather than falling back to hardcoded
   * defaults.  The constructor cannot be async, so we fire-and-forget.
   * Individual public read methods remain synchronous because they read from
   * the in-memory store that the sync populates.
   */
  constructor() {
    // Fire-and-forget: errors are caught inside syncFromFirestore()
    this.syncFromFirestore().catch(() => {
      // Sync failure is non-fatal — in-memory defaults remain available.
    });
  }

  /**
   * Synchronizes Master Admin registries (credits, patients, doctors, hospitals) from Firestore.
   * Each collection is isolated so an admin-only permission-denied (e.g., for signed-in doctors
   * or patients) never aborts syncing publicly/authenticated-readable collections like `doctors`.
   */
  public async syncFromFirestore(): Promise<void> {
    if (!isFirebaseConfigured) return;

    try {
      const summarySnap = await getDoc(doc(db, 'master_credits', 'summary'));
      if (summarySnap.exists()) {
        writeStore(CREDITS_SUMMARY_KEY, summarySnap.data() as CreditSummary);
      }
    } catch {
      // Admin-only collection; expected to fail for non-admin sessions.
    }

    try {
      const historySnap = await getDocs(collection(db, 'master_credits_history'));
      if (!historySnap.empty) {
        writeStore(CREDITS_HISTORY_KEY, historySnap.docs.map(d => ({ id: d.id, ...d.data() })) as CreditTransaction[]);
      }
    } catch {
      // Admin-only collection; expected to fail for non-admin sessions.
    }

    try {
      const ptsSnap = await getDocs(collection(db, 'patients'));
      if (!ptsSnap.empty) {
        writeStore(PATIENTS_KEY, ptsSnap.docs.map(d => ({ id: d.id, ...d.data() })) as MasterPatientRecord[]);
      }
    } catch {
      // Restricted collection; ignore when caller lacks list permission.
    }

    try {
      const drsSnap = await getDocs(collection(db, 'doctors'));
      const rawDocs = drsSnap.docs.map(d => {
        const data = d.data() as Record<string, any>;
        return {
          ...data,
          id: d.id,
          fullName: data.fullName || data.full_name || data.name || 'Doctor',
          email: typeof data.email === 'string' ? data.email : '',
        } as MasterDoctorRecord;
      });
      const verifiedDocs = rawDocs.filter(d =>
        isVerifiedMasterDoctorDoc(d.id, d as unknown as Record<string, unknown>)
      );
      writeStore(DOCTORS_KEY, verifiedDocs);
    } catch (e) {
      console.warn('Firestore doctors sync warning:', e);
    }

    try {
      const hospSnap = await getDocs(collection(db, 'hospitals'));
      if (!hospSnap.empty) {
        writeStore(HOSPITALS_KEY, hospSnap.docs.map(d => ({ id: d.id, ...d.data() })) as MasterHospitalRecord[]);
      }
    } catch (e) {
      console.warn('Firestore hospitals sync warning:', e);
    }
  }

  /**
   * Strict RBAC check: Only super_admin (Master Admin) may mutate credits or global registries.
   */
  public isMasterAdmin(actor?: Partial<MasterAdminActor> | null): boolean {
    if (!actor) return false;
    return actor.role === 'super_admin';
  }

  private async enforceMasterRbac(actor: MasterAdminActor, actionDesc: string): Promise<string | null> {
    if (!this.isMasterAdmin(actor)) {
      await auditLogger.logEvent({
        eventType: 'ACCESS_DENIED',
        status: 'blocked',
        staffId: actor?.staffId || 'UNKNOWN',
        email: actor?.email || 'UNKNOWN',
        role: String(actor?.role || 'unauthorized'),
        details: `RBAC Denied: Attempted Master Admin action "${actionDesc}" without super_admin privileges.`,
      });
      return 'Access Denied: Restricted exclusively to Master Admin users.';
    }
    return null;
  }

  private async enforceDoctorPermission(
    actor: MasterAdminActor,
    permission: 'doctors:manage' | 'doctors:approve' | 'doctors:delete',
    actionDesc: string
  ): Promise<string | null> {
    if (this.isMasterAdmin(actor)) return null;
    if (hasHospitalPermission(actor?.role as HospitalAdminRole, permission)) return null;
    await auditLogger.logEvent({
      eventType: 'ACCESS_DENIED',
      status: 'blocked',
      staffId: actor?.staffId || 'UNKNOWN',
      email: actor?.email || 'UNKNOWN',
      role: String(actor?.role || 'unauthorized'),
      details: `RBAC Denied: Role "${actor?.role || 'unauthorized'}" lacks "${permission}" for "${actionDesc}".`,
    });
    return `Access Denied: Missing "${permission}" permission for ${actionDesc}.`;
  }

  private appendStatusHistory(
    existing: DoctorStatusHistoryEntry[] | undefined,
    fromStatus: string,
    toStatus: string,
    actorEmail: string,
    actorRole: string,
    notes?: string
  ): DoctorStatusHistoryEntry[] {
    const entry: DoctorStatusHistoryEntry = {
      id: `dsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      fromStatus,
      toStatus,
      actorEmail,
      actorRole,
      ...(notes ? { notes } : {}),
      timestamp: new Date().toISOString(),
    };
    return [entry, ...(existing || [])];
  }

  private async dispatchStatusNotification(
    record: MasterDoctorRecord,
    newStatus: MasterDoctorRecord['status'],
    notes?: string
  ): Promise<DoctorNotificationRecord> {
    const subjectMap: Record<MasterDoctorRecord['status'], string> = {
      active: 'Olmera Doctor Portal Registration Approved',
      rejected: 'Olmera Doctor Portal Registration Update',
      deactivated: 'Olmera Doctor Portal Account Deactivated',
      pending_approval: 'Olmera Doctor Portal Registration Received',
    };
    const bodyMap: Record<MasterDoctorRecord['status'], string> = {
      active: `Dear ${record.fullName}, your registration as ${record.hierarchyRole === 'senior_consultant' ? 'Senior Consultant' : 'Junior Resident'} has been approved by the Master Admin. You may now sign in to the Doctor Portal.`,
      rejected: `Dear ${record.fullName}, your registration request was declined by the Master Admin.${notes ? ` Review notes: ${notes}` : ''}`,
      deactivated: `Dear ${record.fullName}, your Doctor Portal access has been deactivated by the Master Admin.`,
      pending_approval: `Dear ${record.fullName}, your registration request has been received and queued for Master Admin approval.`,
    };
    const notification: DoctorNotificationRecord = {
      id: `notif-${Date.now().toString(36)}`,
      doctorId: record.id,
      toEmail: record.email,
      subject: subjectMap[newStatus],
      body: bodyMap[newStatus],
      status: 'sent',
      sentAt: new Date().toISOString(),
    };
    const history = readStore<DoctorNotificationRecord[]>(DOCTOR_NOTIFICATIONS_KEY, []);
    history.unshift(notification);
    writeStore(DOCTOR_NOTIFICATIONS_KEY, history);
    await persistFirestoreDoc('mail', notification.id, {
      to: [notification.toEmail],
      message: { subject: notification.subject, text: notification.body },
      sentAt: notification.sentAt,
    });
    return notification;
  }

  public getDoctorNotifications(): DoctorNotificationRecord[] {
    return readStore<DoctorNotificationRecord[]>(DOCTOR_NOTIFICATIONS_KEY, []);
  }

  // -------------------------------------------------------------------------
  // CREDITS MANAGEMENT
  // -------------------------------------------------------------------------
  public getCreditSummary(): CreditSummary {
    return readStore<CreditSummary>(CREDITS_SUMMARY_KEY, DEFAULT_CREDITS_SUMMARY);
  }

  public getCreditHistory(): CreditTransaction[] {
    return readStore<CreditTransaction[]>(CREDITS_HISTORY_KEY, DEFAULT_CREDIT_HISTORY);
  }

  public async allocateCredits(
    actor: MasterAdminActor,
    params: { amount: number; recipientOrTarget: string; purpose: string }
  ): Promise<{ success: boolean; summary?: CreditSummary; transaction?: CreditTransaction; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'ALLOCATE_CREDITS');
    if (rbacError) return { success: false, error: rbacError };

    const amount = Math.floor(Number(params.amount));
    const recipient = sanitizePlainText(params.recipientOrTarget, 140);
    const purpose = sanitizePlainText(params.purpose, 240);

    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
      return { success: false, error: 'Credit allocation amount must be between 1 and 10,000,000.' };
    }
    if (recipient.length < 2 || purpose.length < 3) {
      return { success: false, error: 'Recipient and allocation purpose are required.' };
    }

    const summary = this.getCreditSummary();
    summary.availableCredits += amount;
    summary.totalAllocatedCredits += amount;
    summary.lastUpdatedAt = new Date().toISOString();
    writeStore(CREDITS_SUMMARY_KEY, summary);

    const tx: CreditTransaction = {
      id: `crd-${Date.now().toString(36)}`,
      type: 'allocation',
      amount,
      balanceAfter: summary.availableCredits,
      recipientOrTarget: recipient,
      purpose,
      performedBy: actor.email,
      timestamp: summary.lastUpdatedAt,
    };

    const history = this.getCreditHistory();
    history.unshift(tx);
    writeStore(CREDITS_HISTORY_KEY, history);

    await persistFirestoreDoc('master_credits', 'summary', summary as unknown as Record<string, any>);
    await persistFirestoreDoc('master_credits_history', tx.id, tx as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Allocated ${amount.toLocaleString()} credits to "${recipient}" (${purpose}). New balance: ${summary.availableCredits.toLocaleString()}.`,
    });

    return { success: true, summary, transaction: tx };
  }

  public async recordCreditUsage(
    actor: MasterAdminActor,
    params: { amount: number; recipientOrTarget: string; purpose: string }
  ): Promise<{ success: boolean; summary?: CreditSummary; transaction?: CreditTransaction; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'DEDUCT_CREDITS');
    if (rbacError) return { success: false, error: rbacError };

    const amount = Math.floor(Number(params.amount));
    const target = sanitizePlainText(params.recipientOrTarget, 140);
    const purpose = sanitizePlainText(params.purpose, 240);

    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, error: 'Credit usage amount must be greater than zero.' };
    }
    if (target.length < 2 || purpose.length < 3) {
      return { success: false, error: 'Target facility/module and usage reason are required.' };
    }

    const summary = this.getCreditSummary();
    if (amount > summary.availableCredits) {
      return { success: false, error: `Insufficient credit balance (${summary.availableCredits.toLocaleString()} available).` };
    }

    summary.availableCredits -= amount;
    summary.totalUsedCredits += amount;
    summary.lastUpdatedAt = new Date().toISOString();
    writeStore(CREDITS_SUMMARY_KEY, summary);

    const tx: CreditTransaction = {
      id: `crd-${Date.now().toString(36)}`,
      type: 'usage',
      amount,
      balanceAfter: summary.availableCredits,
      recipientOrTarget: target,
      purpose,
      performedBy: actor.email,
      timestamp: summary.lastUpdatedAt,
    };

    const history = this.getCreditHistory();
    history.unshift(tx);
    writeStore(CREDITS_HISTORY_KEY, history);

    await persistFirestoreDoc('master_credits', 'summary', summary as unknown as Record<string, any>);
    await persistFirestoreDoc('master_credits_history', tx.id, tx as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Recorded usage of ${amount.toLocaleString()} credits for "${target}" (${purpose}). Remaining balance: ${summary.availableCredits.toLocaleString()}.`,
    });

    return { success: true, summary, transaction: tx };
  }

  // -------------------------------------------------------------------------
  // PATIENTS CRUD
  // -------------------------------------------------------------------------
  public getPatients(): MasterPatientRecord[] {
    return readStore<MasterPatientRecord[]>(PATIENTS_KEY, DEFAULT_PATIENTS);
  }

  public async addPatient(
    actor: MasterAdminActor,
    input: Omit<MasterPatientRecord, 'id' | 'registeredAt' | 'updatedAt'>
  ): Promise<{ success: boolean; record?: MasterPatientRecord; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'ADD_PATIENT');
    if (rbacError) return { success: false, error: rbacError };

    const fullName = sanitizePlainText(input.fullName, 120);
    const email = sanitizePlainText(input.email, 254).toLowerCase();
    const phone = sanitizePlainText(input.phone, 30);
    const city = sanitizePlainText(input.city, 80);
    const age = Number(input.age);

    if (fullName.length < 2) return { success: false, error: 'Patient full name is required.' };
    if (!validateEmailAddress(email)) return { success: false, error: 'Valid patient email is required.' };
    if (phone.length < 7) return { success: false, error: 'Valid contact phone number is required.' };
    if (!Number.isFinite(age) || age < 0 || age > 125) return { success: false, error: 'Patient age must be between 0 and 125.' };

    const list = this.getPatients();
    if (list.some(p => p.email.toLowerCase() === email)) {
      return { success: false, error: 'A patient with this email already exists.' };
    }

    const now = new Date().toISOString();
    const record: MasterPatientRecord = {
      id: `pt-${Date.now().toString(36)}`,
      fullName,
      email,
      phone,
      age,
      gender: input.gender || 'Other',
      bloodGroup: sanitizePlainText(input.bloodGroup || 'O+', 10),
      city: city || 'Network Hub',
      status: input.status || 'active',
      registeredAt: now,
      updatedAt: now,
    };

    list.unshift(record);
    writeStore(PATIENTS_KEY, list);
    await persistFirestoreDoc('patients', record.id, record as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Added patient record "${record.fullName}" (${record.id}).`,
    });

    return { success: true, record };
  }

  public async updatePatient(
    actor: MasterAdminActor,
    id: string,
    updates: Partial<Omit<MasterPatientRecord, 'id' | 'registeredAt' | 'updatedAt'>>
  ): Promise<{ success: boolean; record?: MasterPatientRecord; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'EDIT_PATIENT');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getPatients();
    const idx = list.findIndex(p => p.id === id);
    if (idx === -1) return { success: false, error: 'Patient record not found.' };

    if (updates.email && !validateEmailAddress(updates.email)) {
      return { success: false, error: 'Invalid email address.' };
    }

    list[idx] = {
      ...list[idx],
      ...(updates.fullName !== undefined ? { fullName: sanitizePlainText(updates.fullName, 120) } : {}),
      ...(updates.email !== undefined ? { email: sanitizePlainText(updates.email, 254).toLowerCase() } : {}),
      ...(updates.phone !== undefined ? { phone: sanitizePlainText(updates.phone, 30) } : {}),
      ...(updates.age !== undefined ? { age: Number(updates.age) } : {}),
      ...(updates.gender !== undefined ? { gender: updates.gender } : {}),
      ...(updates.bloodGroup !== undefined ? { bloodGroup: sanitizePlainText(updates.bloodGroup, 10) } : {}),
      ...(updates.city !== undefined ? { city: sanitizePlainText(updates.city, 80) } : {}),
      ...(updates.status !== undefined ? { status: updates.status } : {}),
      updatedAt: new Date().toISOString(),
    };

    writeStore(PATIENTS_KEY, list);
    await persistFirestoreDoc('patients', list[idx].id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Updated patient record "${list[idx].fullName}" (${id}).`,
    });

    return { success: true, record: list[idx] };
  }

  public async deletePatient(
    actor: MasterAdminActor,
    id: string
  ): Promise<{ success: boolean; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'DELETE_PATIENT');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getPatients();
    const target = list.find(p => p.id === id);
    if (!target) return { success: false, error: 'Patient record not found.' };

    writeStore(PATIENTS_KEY, list.filter(p => p.id !== id));
    await deleteFirestoreDoc('patients', id);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'warning',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Deleted patient record "${target.fullName}" (${id}).`,
    });

    return { success: true };
  }

  // -------------------------------------------------------------------------
  // DOCTORS CRUD
  // -------------------------------------------------------------------------
  public subscribe(listener: () => void): () => void {
    masterListeners.add(listener);
    return () => {
      masterListeners.delete(listener);
    };
  }

  public getDoctors(includeArchived = false): MasterDoctorRecord[] {
    const all = deduplicateDoctors(readStore<MasterDoctorRecord[]>(DOCTORS_KEY, []));
    return includeArchived ? all : all.filter(d => !d.isDeleted);
  }

  public getActiveDoctors(): MasterDoctorRecord[] {
    return this.getDoctors(false).filter(
      d =>
        d.status === 'active' &&
        !d.isDeleted &&
        !isLegacySeedDoctorId(d.id) &&
        normalizeExplicitDoctorRole(d.hierarchyRole) !== null
    );
  }

  public getCareTeamDoctorDirectory(): CareTeamDoctorDirectory {
    return buildCareTeamDoctorDirectory(
      this.getActiveDoctors() as unknown as Array<Record<string, unknown> & { id: string }>
    );
  }

  public syncDoctorsFromSnapshot(
    rawDocs: Array<Record<string, unknown> & { id: string }>
  ): CareTeamDoctorDirectory {
    const verified = rawDocs
      .filter(d => isVerifiedMasterDoctorDoc(d.id, d))
      .map(d => ({
        ...d,
        fullName: String(d.fullName || d.full_name || d.name || d.displayName || '').trim(),
        email: typeof d.email === 'string' ? d.email : '',
      })) as MasterDoctorRecord[];
    writeStore(DOCTORS_KEY, verified);
    return this.getCareTeamDoctorDirectory();
  }

  public getSpecialityCounts(): SpecialityCount[] {
    const active = this.getActiveDoctors();
    const map = new Map<string, { name: string; count: number }>();
    for (const doc of active) {
      const raw = (doc.specialization || doc.department || '').trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { name: raw, count: 1 });
      }
    }
    return Array.from(map.values())
      .filter(item => item.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .map(item => ({
        name: item.name,
        count: item.count,
        label: `${item.name} – ${item.count}`,
      }));
  }

  public getActiveSpecialityNames(): string[] {
    return this.getSpecialityCounts().map(s => s.name);
  }

  public getHospitalDoctorCounts(): HospitalDoctorCount[] {
    const hospitals = this.getHospitals().filter(
      h => !h.status || String(h.status).toLowerCase() === 'operational'
    );
    const activeDoctors = this.getActiveDoctors();
    return hospitals.map(hospital => {
      const normalizedHospital: MasterHospitalRecord = {
        ...hospital,
        totalBeds: Number(hospital.totalBeds) || 0,
        icuBeds: Number(hospital.icuBeds) || 0,
        status: hospital.status || 'operational',
      };
      const hName = (normalizedHospital.name || '').trim().toLowerCase();
      const doctorCount = activeDoctors.filter(
        d => (d.hospitalName || '').trim().toLowerCase() === hName
      ).length;
      return {
        hospital: normalizedHospital,
        doctorCount,
        label: `${normalizedHospital.name} – ${doctorCount}`,
      };
    });
  }

  public getArchivedDoctors(): MasterDoctorRecord[] {
    return deduplicateDoctors(readStore<MasterDoctorRecord[]>(DOCTORS_KEY, [])).filter(
      d => d.isDeleted === true
    );
  }

  public async addDoctor(
    actor: MasterAdminActor,
    input: Omit<MasterDoctorRecord, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:manage', 'ADD_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const fullName = sanitizePlainText(input.fullName, 120);
    const email = sanitizePlainText(input.email, 254).toLowerCase();
    const specialization = sanitizePlainText(input.specialization, 100);
    const department = sanitizePlainText(input.department || input.specialization, 100);
    const qualification = sanitizePlainText(input.qualification, 120);
    const hospitalName = sanitizePlainText(input.hospitalName, 140);
    const licenseNumber = sanitizePlainText(input.licenseNumber || '', 60);
    const exp = Number(input.experienceYears);

    if (fullName.length < 2) return { success: false, error: 'Doctor full name is required.' };
    if (!validateEmailAddress(email)) return { success: false, error: 'Valid doctor email is required.' };
    if (specialization.length < 2) return { success: false, error: 'Specialization is required.' };
    if (!Number.isFinite(exp) || exp < 0 || exp > 65) return { success: false, error: 'Experience years must be between 0 and 65.' };

    const list = this.getDoctors(true);
    if (list.some(d => !d.isDeleted && d.email.toLowerCase() === email)) {
      return { success: false, error: 'A doctor with this email is already registered.' };
    }

    const assignedSenior =
      (input.hierarchyRole || 'senior_consultant') === 'junior_resident' && input.assignedSeniorDoctorId
        ? list.find(
            d =>
              !d.isDeleted &&
              (d.id === input.assignedSeniorDoctorId || d.user_id === input.assignedSeniorDoctorId) &&
              normalizeExplicitDoctorRole(d.hierarchyRole) === 'senior_consultant'
          )
        : undefined;
    const now = new Date().toISOString();
    const initialStatus = input.status || 'active';
    const record: MasterDoctorRecord = {
      id: `doc-${Date.now().toString(36)}`,
      fullName,
      email,
      phone: sanitizePlainText(input.phone || '+91 891 000 0000', 30),
      department,
      specialization,
      qualification: qualification || 'MBBS, MD',
      experienceYears: exp,
      hospitalName: hospitalName || 'Olmera Institute of Medical Sciences',
      hierarchyRole: input.hierarchyRole || 'senior_consultant',
      ...(assignedSenior
        ? {
            assignedSeniorDoctorId: assignedSenior.user_id || assignedSenior.id,
            assignedSeniorDoctorName: assignedSenior.fullName,
          }
        : {}),
      status: initialStatus,
      ...(licenseNumber ? { licenseNumber } : {}),
      ...(input.uploadedDocuments ? { uploadedDocuments: input.uploadedDocuments } : {}),
      isDeleted: false,
      statusHistory: this.appendStatusHistory(
        undefined,
        'none',
        initialStatus,
        actor.email,
        String(actor.role),
        'Doctor account created via Master Admin Portal'
      ),
      createdAt: now,
      updatedAt: now,
    };

    list.unshift(record);
    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(record);
    await persistFirestoreDoc('doctors', record.id, record as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Added doctor "${record.fullName}" (${record.specialization}, ${record.id}, status: ${record.status}).`,
    });

    return { success: true, record };
  }

  /**
   * Submit a new doctor or junior doctor registration request for Master Admin approval.
   * Newly registered doctors CANNOT log in until approved by the Master Admin.
   */
  public validateHospitalNameUnique(name: string): { valid: boolean; normalized: string; error?: string } {
    const normalized = sanitizePlainText(name, 140).trim();
    if (normalized.length < 3) {
      return {
        valid: false,
        normalized,
        error: 'Please enter a valid full hospital name (at least 3 characters).',
      };
    }
    const lower = normalized.toLowerCase();
    const duplicate = this.getHospitals().find(h => h.name.trim().toLowerCase() === lower);
    if (duplicate) {
      return {
        valid: false,
        normalized,
        error: `Hospital "${duplicate.name}" already exists in the official hospital list.`,
      };
    }
    return { valid: true, normalized };
  }

  public async submitDoctorRegistrationRequest(input: {
    fullName: string;
    email: string;
    phone?: string;
    department?: string;
    specialization?: string;
    qualification?: string;
    experienceYears?: number;
    hospitalName?: string;
    isCustomHospital?: boolean;
    customHospitalName?: string;
    hierarchyRole?: 'senior_consultant' | 'junior_resident';
    licenseNumber?: string;
    uploadedDocuments?: DoctorDocumentItem[];
  }): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const fullName = sanitizePlainText(input.fullName, 120);
    const email = sanitizePlainText(input.email, 254).toLowerCase();
    const specialization = sanitizePlainText(input.specialization || 'General Medicine', 100);
    const department = sanitizePlainText(input.department || specialization, 100);
    const qualification = sanitizePlainText(input.qualification || 'MBBS', 120);
    const isCustomHospital = Boolean(input.isCustomHospital);
    let hospitalName = sanitizePlainText(input.hospitalName || 'Olmera Institute of Medical Sciences', 140);
    let customHospitalName: string | undefined;

    if (isCustomHospital) {
      const check = this.validateHospitalNameUnique(input.customHospitalName || input.hospitalName || '');
      if (!check.valid) {
        return { success: false, error: check.error };
      }
      hospitalName = check.normalized;
      customHospitalName = check.normalized;
    }

    const licenseNumber = sanitizePlainText(input.licenseNumber || '', 60);
    const exp = Number.isFinite(Number(input.experienceYears)) ? Number(input.experienceYears) : 1;

    if (fullName.length < 2) return { success: false, error: 'Doctor full name is required.' };
    if (!validateEmailAddress(email)) return { success: false, error: 'Valid doctor email is required.' };

    const list = this.getDoctors(true);
    const existingIdx = list.findIndex(d => !d.isDeleted && d.email.toLowerCase() === email);
    const now = new Date().toISOString();

    if (existingIdx !== -1) {
      const existing = list[existingIdx];
      if (existing.status === 'active') {
        return { success: false, error: 'A doctor account with this email is already active.' };
      }
      if (existing.status === 'pending_approval') {
        return { success: false, error: 'Your registration request is already pending Master Admin approval.' };
      }
      const prevStatus = existing.status;
      list[existingIdx] = {
        ...existing,
        fullName,
        phone: sanitizePlainText(input.phone || existing.phone, 30),
        department,
        specialization,
        qualification,
        experienceYears: exp,
        hospitalName,
        isCustomHospital,
        ...(customHospitalName ? { customHospitalName } : { customHospitalName: undefined }),
        hierarchyRole: input.hierarchyRole || existing.hierarchyRole,
        ...(licenseNumber ? { licenseNumber } : {}),
        ...(input.uploadedDocuments ? { uploadedDocuments: input.uploadedDocuments } : {}),
        status: 'pending_approval',
        requestedAt: now,
        rejectionReason: undefined,
        statusHistory: this.appendStatusHistory(
          existing.statusHistory,
          prevStatus,
          'pending_approval',
          email,
          input.hierarchyRole || existing.hierarchyRole,
          'Re-submitted registration request'
        ),
        updatedAt: now,
      };
      writeStore(DOCTORS_KEY, list);
      doctorManagementService.syncDoctorFromMasterAdmin(list[existingIdx]);
      await this.dispatchStatusNotification(list[existingIdx], 'pending_approval');
      await persistFirestoreDoc('doctors', list[existingIdx].id, list[existingIdx] as unknown as Record<string, any>);
      return { success: true, record: list[existingIdx] };
    }

    const record: MasterDoctorRecord = {
      id: `doc-req-${Date.now().toString(36)}`,
      fullName,
      email,
      phone: sanitizePlainText(input.phone || '+91 00000 00000', 30),
      department,
      specialization,
      qualification,
      experienceYears: Math.max(0, Math.min(65, exp)),
      hospitalName,
      ...(isCustomHospital ? { isCustomHospital: true, customHospitalName } : {}),
      hierarchyRole: input.hierarchyRole || 'junior_resident',
      status: 'pending_approval',
      ...(licenseNumber ? { licenseNumber } : {}),
      uploadedDocuments: input.uploadedDocuments || [
        { name: `${fullName.replace(/\s+/g, '_')}_Medical_License.pdf`, type: 'Medical License', uploadedAt: now }
      ],
      requestedAt: now,
      isDeleted: false,
      statusHistory: this.appendStatusHistory(
        undefined,
        'unregistered',
        'pending_approval',
        email,
        input.hierarchyRole || 'junior_resident',
        'Submitted registration request for Master Admin review'
      ),
      createdAt: now,
      updatedAt: now,
    };

    list.unshift(record);
    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(record);
    await this.dispatchStatusNotification(record, 'pending_approval');
    await persistFirestoreDoc('doctors', record.id, record as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      email: record.email,
      role: record.hierarchyRole,
      details: `Doctor registration request submitted by "${record.fullName}" (${record.email}, ${record.hierarchyRole}) — pending Master Admin approval.`,
    });

    return { success: true, record };
  }

  public getPendingDoctorRequests(): MasterDoctorRecord[] {
    return this.getDoctors().filter(d => d.status === 'pending_approval');
  }

  public async approveDoctor(
    actor: MasterAdminActor,
    id: string,
    notes?: string
  ): Promise<{
    success: boolean;
    record?: MasterDoctorRecord;
    hospitalRecord?: MasterHospitalRecord;
    hospitalAdded?: boolean;
    error?: string;
  }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:approve', 'APPROVE_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getDoctors(true);
    const idx = list.findIndex(d => d.id === id);
    if (idx === -1) return { success: false, error: 'Doctor registration record not found.' };

    const target = list[idx];
    let hospitalRecord: MasterHospitalRecord | undefined;
    let hospitalAdded = false;

    if (target.isCustomHospital && (target.customHospitalName || target.hospitalName)) {
      const requestedHospital = target.customHospitalName || target.hospitalName;
      const uniqueCheck = this.validateHospitalNameUnique(requestedHospital);
      if (uniqueCheck.valid) {
        const currentHospitals = this.getHospitals();
        const codePrefix = uniqueCheck.normalized
          .replace(/[^A-Za-z]/g, '')
          .slice(0, 4)
          .toUpperCase() || 'HOSP';
        const uniqueCode = `${codePrefix}-${String(currentHospitals.length + 1).padStart(2, '0')}`;
        const hospNow = new Date().toISOString();
        hospitalRecord = {
          id: `hosp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: uniqueCheck.normalized,
          city: 'Partner Campus',
          code: uniqueCode,
          totalBeds: 100,
          icuBeds: 15,
          contactEmail: target.email,
          status: 'operational',
          createdAt: hospNow,
          updatedAt: hospNow,
        };
        currentHospitals.unshift(hospitalRecord);
        writeStore(HOSPITALS_KEY, currentHospitals);
        await persistFirestoreDoc('hospitals', hospitalRecord.id, hospitalRecord as unknown as Record<string, any>);
        hospitalAdded = true;

        await auditLogger.logEvent({
          eventType: 'ELEVATED_ACTION',
          status: 'success',
          staffId: actor.staffId,
          email: actor.email,
          role: String(actor.role),
          details: `Approved custom hospital "${hospitalRecord.name}" (${hospitalRecord.code}) from doctor registration "${target.fullName}" and added to official hospital list.`,
        });
      }
    }

    const prevStatus = list[idx].status;
    const now = new Date().toISOString();
    list[idx] = {
      ...list[idx],
      isDeleted: false,
      status: 'active',
      reviewedBy: actor.email,
      reviewedAt: now,
      rejectionReason: undefined,
      statusHistory: this.appendStatusHistory(
        list[idx].statusHistory,
        prevStatus,
        'active',
        actor.email,
        String(actor.role),
        notes || 'Approved by Master Admin'
      ),
      updatedAt: now,
    };

    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(list[idx]);
    await this.dispatchStatusNotification(list[idx], 'active', notes);
    await persistFirestoreDoc('doctors', list[idx].id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Approved doctor registration for "${list[idx].fullName}" (${list[idx].email}, ${list[idx].hierarchyRole}). Notification email dispatched.`,
    });

    return { success: true, record: list[idx], hospitalRecord, hospitalAdded };
  }

  public async rejectDoctor(
    actor: MasterAdminActor,
    id: string,
    reason?: string
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:approve', 'REJECT_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getDoctors(true);
    const idx = list.findIndex(d => d.id === id);
    if (idx === -1) return { success: false, error: 'Doctor registration record not found.' };

    const prevStatus = list[idx].status;
    const cleanReason = sanitizePlainText(reason || 'Registration declined by Master Admin.', 240);
    const now = new Date().toISOString();
    list[idx] = {
      ...list[idx],
      status: 'rejected',
      reviewedBy: actor.email,
      reviewedAt: now,
      rejectionReason: cleanReason,
      statusHistory: this.appendStatusHistory(
        list[idx].statusHistory,
        prevStatus,
        'rejected',
        actor.email,
        String(actor.role),
        cleanReason
      ),
      updatedAt: now,
    };

    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(list[idx]);
    await this.dispatchStatusNotification(list[idx], 'rejected', cleanReason);
    await persistFirestoreDoc('doctors', list[idx].id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'warning',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Rejected doctor registration for "${list[idx].fullName}" (${list[idx].email}): ${cleanReason}. Notification email dispatched.`,
    });

    return { success: true, record: list[idx] };
  }

  /**
   * Authoritative Master Admin gate for Doctor Portal login access.
   * Only non-archived doctors with status === 'active' may access the Doctor Portal.
   */
  public checkDoctorLoginAccess(email: string): {
    allowed: boolean;
    status?: MasterDoctorRecord['status'];
    reason?: string;
    record?: MasterDoctorRecord;
  } {
    const cleanEmail = sanitizePlainText(email, 254).toLowerCase();
    if (!cleanEmail) {
      return { allowed: false, reason: 'Doctor email is required.' };
    }

    const record = this.getDoctors(true).find(
      d => (d.email || '').trim().toLowerCase() === cleanEmail
    );
    if (!record) {
      return {
        allowed: false,
        reason: 'No approved doctor account found for this email. Please submit a registration request and wait for Master Admin approval.',
      };
    }

    if (record.isDeleted) {
      return {
        allowed: false,
        status: 'deactivated',
        record,
        reason: 'This doctor account has been archived by the Master Admin and can no longer access the Doctor Portal.',
      };
    }

    if (record.status === 'pending_approval') {
      return {
        allowed: false,
        status: 'pending_approval',
        record,
        reason: 'Your doctor registration is pending Master Admin approval. You cannot access the Doctor Portal until approved.',
      };
    }

    if (record.status === 'rejected') {
      return {
        allowed: false,
        status: 'rejected',
        record,
        reason: record.rejectionReason
          ? `Your doctor registration was rejected: ${record.rejectionReason}`
          : 'Your doctor registration request was rejected by the Master Admin.',
      };
    }

    if (record.status === 'deactivated') {
      return {
        allowed: false,
        status: 'deactivated',
        record,
        reason: 'Your doctor account has been deactivated by the Master Admin.',
      };
    }

    if (record.status !== 'active') {
      return {
        allowed: false,
        status: record.status,
        record,
        reason: 'No approved doctor account found for this email. Please submit a registration request and wait for Master Admin approval.',
      };
    }

    return { allowed: true, status: 'active', record };
  }

  /**
   * Authoritative async Doctor Portal login gate backed directly by Firestore `doctors`.
   * Must be called AFTER Firebase Auth sign-in so `isSignedIn()` rules permit reading `doctors`.
   */
  public async verifyDoctorLoginAccessRemote(
    email: string,
    uid?: string
  ): Promise<{
    allowed: boolean;
    status?: MasterDoctorRecord['status'];
    reason?: string;
    record?: MasterDoctorRecord;
  }> {
    const cleanEmail = sanitizePlainText(email, 254).toLowerCase();
    const cleanUid = (uid || '').trim();
    if (!cleanEmail && !cleanUid) {
      return { allowed: false, reason: 'Doctor email is required.' };
    }

    if (isFirebaseConfigured) {
      try {
        // Targeted lookups only — never scan the full `doctors` collection.
        const candidates: MasterDoctorRecord[] = [];
        const seenIds = new Set<string>();
        const collectSnapshot = (snap: any) => {
          if (!snap) return;
          const docs = snap.docs
            ? snap.docs
            : typeof snap.exists === 'function' && snap.exists()
              ? [snap]
              : [];
          for (const d of docs) {
            if (seenIds.has(d.id)) continue;
            seenIds.add(d.id);
            const data = d.data() as Record<string, any>;
            candidates.push({
              ...data,
              id: d.id,
              fullName: data.fullName || data.full_name || data.name || 'Doctor',
              email: typeof data.email === 'string' ? data.email : '',
              status: data.status as MasterDoctorRecord['status'],
            } as MasterDoctorRecord);
          }
        };

        const lookups: Promise<unknown>[] = [];
        if (cleanEmail) {
          lookups.push(
            getDocs(query(collection(db, 'doctors'), where('email', '==', cleanEmail), limit(5)))
          );
        }
        if (cleanUid) {
          lookups.push(getDoc(doc(db, 'doctors', cleanUid)));
          lookups.push(
            getDocs(query(collection(db, 'doctors'), where('user_id', '==', cleanUid), limit(5)))
          );
          lookups.push(
            getDocs(query(collection(db, 'doctors'), where('userId', '==', cleanUid), limit(5)))
          );
        }

        const snapshots = await Promise.all(lookups.map((p) => p.catch(() => null)));
        snapshots.forEach(collectSnapshot);

        const matched = candidates.find((rec) => {
          const recEmail = (rec.email || '').trim().toLowerCase();
          const recUserId = String((rec as any).user_id || '').trim();
          const recUserIdCamel = String((rec as any).userId || '').trim();
          return (
            (cleanEmail && recEmail === cleanEmail) ||
            (cleanUid && (rec.id === cleanUid || recUserId === cleanUid || recUserIdCamel === cleanUid))
          );
        });

        if (matched) {
          // Cache the authoritative record locally so Doctor Portal & Profile see it immediately.
          const current = this.getDoctors(true);
          const idx = current.findIndex(
            (d) =>
              d.id === matched.id ||
              (matched.email && (d.email || '').trim().toLowerCase() === matched.email.trim().toLowerCase())
          );
          const next = [...current];
          if (idx >= 0) next[idx] = { ...next[idx], ...matched };
          else next.push(matched);
          writeStore(DOCTORS_KEY, next);

          if (matched.status === 'active' && !matched.isDeleted) {
            try {
              doctorManagementService.syncDoctorFromMasterAdmin(matched);
            } catch {
              // Non-fatal local sync warning
            }
          }

          if (matched.isDeleted) {
            return {
              allowed: false,
              status: 'deactivated',
              record: matched,
              reason: 'This doctor account has been archived by the Master Admin and can no longer access the Doctor Portal.',
            };
          }
          if (matched.status === 'pending_approval') {
            return {
              allowed: false,
              status: 'pending_approval',
              record: matched,
              reason: 'Your doctor registration is pending Master Admin approval. You cannot access the Doctor Portal until approved.',
            };
          }
          if (matched.status === 'rejected') {
            return {
              allowed: false,
              status: 'rejected',
              record: matched,
              reason: matched.rejectionReason
                ? `Your doctor registration was rejected: ${matched.rejectionReason}`
                : 'Your doctor registration request was rejected by the Master Admin.',
            };
          }
          if (matched.status === 'deactivated') {
            return {
              allowed: false,
              status: 'deactivated',
              record: matched,
              reason: 'Your doctor account has been deactivated by the Master Admin.',
            };
          }
          if (matched.status === 'active') {
            return { allowed: true, status: 'active', record: matched };
          }
        }
      } catch (err) {
        console.warn('Remote doctor access verification failed; falling back to local cache:', err);
      }
    }

    return this.checkDoctorLoginAccess(cleanEmail);
  }

  /**
   * API endpoint guard for Doctor Portal operations.
   */
  public assertDoctorPortalApiAccess(email: string): {
    allowed: boolean;
    statusCode: 200 | 403;
    error?: string;
    record?: MasterDoctorRecord;
  } {
    const check = this.checkDoctorLoginAccess(email);
    if (!check.allowed) {
      return {
        allowed: false,
        statusCode: 403,
        error: check.reason || '403 Forbidden: Doctor account is not approved for Doctor Portal API access.',
      };
    }
    return { allowed: true, statusCode: 200, record: check.record };
  }

  public async updateDoctorSchedule(
    doctorIdOrEmail: string,
    schedule: {
      available_days?: string[];
      available_hours_start?: string;
      available_hours_end?: string;
      slot_duration_minutes?: number;
      slot_windows?: DoctorSlotWindow[];
    }
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const key = (doctorIdOrEmail || '').trim().toLowerCase();
    if (!key) return { success: false, error: 'Doctor identifier is required.' };

    const list = this.getDoctors(true);
    const idx = list.findIndex(
      d => d.id.toLowerCase() === key || (d.email || '').trim().toLowerCase() === key
    );
    if (idx === -1) return { success: false, error: 'Doctor record not found.' };

    const now = new Date().toISOString();
    list[idx] = normalizeDoctorRecord({
      ...list[idx],
      ...(schedule.available_days ? { available_days: schedule.available_days } : {}),
      ...(schedule.available_hours_start ? { available_hours_start: schedule.available_hours_start } : {}),
      ...(schedule.available_hours_end ? { available_hours_end: schedule.available_hours_end } : {}),
      ...(schedule.slot_duration_minutes ? { slot_duration_minutes: schedule.slot_duration_minutes } : {}),
      ...(schedule.slot_windows ? { slot_windows: schedule.slot_windows } : {}),
      updatedAt: now,
    });

    writeStore(DOCTORS_KEY, list);
    await persistFirestoreDoc('doctors', list[idx].id, list[idx] as unknown as Record<string, any>);
    return { success: true, record: list[idx] };
  }

  public async updateDoctor(
    actor: MasterAdminActor,
    id: string,
    updates: Partial<Omit<MasterDoctorRecord, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:manage', 'EDIT_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getDoctors(true);
    const idx = list.findIndex(d => d.id === id);
    if (idx === -1) return { success: false, error: 'Doctor record not found.' };

    if (updates.email && !validateEmailAddress(updates.email)) {
      return { success: false, error: 'Invalid email address.' };
    }

    const prevStatus = list[idx].status;
    const nextStatus = updates.status ?? prevStatus;
    const statusChanged = nextStatus !== prevStatus;
    const nextRole = updates.hierarchyRole ?? list[idx].hierarchyRole;
    const nextSeniorId =
      nextRole === 'junior_resident'
        ? (updates.assignedSeniorDoctorId !== undefined
            ? updates.assignedSeniorDoctorId
            : list[idx].assignedSeniorDoctorId)
        : undefined;
    const matchedSenior = nextSeniorId
      ? list.find(
          d =>
            !d.isDeleted &&
            (d.id === nextSeniorId || d.user_id === nextSeniorId) &&
            normalizeExplicitDoctorRole(d.hierarchyRole) === 'senior_consultant'
        )
      : undefined;

    list[idx] = {
      ...list[idx],
      ...(updates.fullName !== undefined ? { fullName: sanitizePlainText(updates.fullName, 120) } : {}),
      ...(updates.email !== undefined ? { email: sanitizePlainText(updates.email, 254).toLowerCase() } : {}),
      ...(updates.phone !== undefined ? { phone: sanitizePlainText(updates.phone, 30) } : {}),
      ...(updates.department !== undefined ? { department: sanitizePlainText(updates.department, 100) } : {}),
      ...(updates.specialization !== undefined ? { specialization: sanitizePlainText(updates.specialization, 100) } : {}),
      ...(updates.qualification !== undefined ? { qualification: sanitizePlainText(updates.qualification, 120) } : {}),
      ...(updates.experienceYears !== undefined ? { experienceYears: Number(updates.experienceYears) } : {}),
      ...(updates.hospitalName !== undefined ? { hospitalName: sanitizePlainText(updates.hospitalName, 140) } : {}),
      ...(updates.licenseNumber !== undefined ? { licenseNumber: sanitizePlainText(updates.licenseNumber, 60) } : {}),
      ...(updates.hierarchyRole !== undefined ? { hierarchyRole: updates.hierarchyRole } : {}),
      ...(updates.status !== undefined ? { status: updates.status } : {}),
      assignedSeniorDoctorId:
        nextRole === 'junior_resident'
          ? (matchedSenior ? (matchedSenior.user_id || matchedSenior.id) : (nextSeniorId || undefined))
          : undefined,
      assignedSeniorDoctorName:
        nextRole === 'junior_resident'
          ? (matchedSenior?.fullName || updates.assignedSeniorDoctorName || list[idx].assignedSeniorDoctorName)
          : undefined,
      ...(statusChanged
        ? {
            statusHistory: this.appendStatusHistory(
              list[idx].statusHistory,
              prevStatus,
              nextStatus,
              actor.email,
              String(actor.role),
              'Account status updated by administrator'
            ),
          }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(list[idx]);
    if (statusChanged) {
      await this.dispatchStatusNotification(list[idx], nextStatus);
    }
    await persistFirestoreDoc('doctors', list[idx].id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Updated doctor record "${list[idx].fullName}" (${id})${statusChanged ? ` [status: ${prevStatus} -> ${nextStatus}]` : ''}.`,
    });

    return { success: true, record: list[idx] };
  }

  /**
   * Soft-deletes and archives a doctor account while preserving immutable status history.
   */
  public async deleteDoctor(
    actor: MasterAdminActor,
    id: string
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:delete', 'DELETE_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getDoctors(true);
    const idx = list.findIndex(d => d.id === id);
    if (idx === -1) {
      await auditLogger.logEvent({
        eventType: 'ELEVATED_ACTION',
        status: 'failure',
        staffId: actor.staffId,
        email: actor.email,
        role: String(actor.role),
        details: `Soft-delete failed: doctor record (${id}) not found.`,
      });
      return { success: false, error: 'Doctor record not found.' };
    }

    const target = list[idx];
    if (target.isDeleted) {
      return { success: false, error: `Doctor record "${target.fullName}" is already archived.` };
    }
    const now = new Date().toISOString();
    const prevStatus = target.status;

    list[idx] = {
      ...target,
      isDeleted: true,
      deletedAt: now,
      deletedBy: actor.email,
      status: 'deactivated',
      statusHistory: this.appendStatusHistory(
        target.statusHistory,
        prevStatus,
        'archived',
        actor.email,
        String(actor.role),
        'Soft-deleted and archived by Master Admin'
      ),
      updatedAt: now,
    };

    writeStore(DOCTORS_KEY, list);
    doctorManagementService.removeDoctorByEmailOrId(id, target.email);
    await persistFirestoreDoc('doctors', id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'warning',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Archived (soft-deleted) doctor record "${target.fullName}" (${id}).`,
    });

    return { success: true, record: list[idx] };
  }

  public async restoreDoctor(
    actor: MasterAdminActor,
    id: string
  ): Promise<{ success: boolean; record?: MasterDoctorRecord; error?: string }> {
    const rbacError = await this.enforceDoctorPermission(actor, 'doctors:approve', 'RESTORE_DOCTOR');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getDoctors(true);
    const idx = list.findIndex(d => d.id === id);
    if (idx === -1) return { success: false, error: 'Archived doctor record not found.' };

    const now = new Date().toISOString();
    list[idx] = {
      ...list[idx],
      isDeleted: false,
      deletedAt: undefined,
      deletedBy: undefined,
      status: 'active',
      statusHistory: this.appendStatusHistory(
        list[idx].statusHistory,
        'archived',
        'active',
        actor.email,
        String(actor.role),
        'Restored and reactivated by Master Admin'
      ),
      updatedAt: now,
    };

    writeStore(DOCTORS_KEY, list);
    doctorManagementService.syncDoctorFromMasterAdmin(list[idx]);
    await this.dispatchStatusNotification(list[idx], 'active');
    await persistFirestoreDoc('doctors', id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Restored archived doctor "${list[idx].fullName}" (${id}) to active status.`,
    });

    return { success: true, record: list[idx] };
  }

  // -------------------------------------------------------------------------
  // HOSPITALS CRUD
  // -------------------------------------------------------------------------
  public getHospitals(): MasterHospitalRecord[] {
    return deduplicateHospitals(readStore<MasterHospitalRecord[]>(HOSPITALS_KEY, DEFAULT_HOSPITALS));
  }

  public async addHospital(
    actor: MasterAdminActor,
    input: Omit<MasterHospitalRecord, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<{ success: boolean; record?: MasterHospitalRecord; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'ADD_HOSPITAL');
    if (rbacError) return { success: false, error: rbacError };

    const name = sanitizePlainText(input.name, 140);
    const city = sanitizePlainText(input.city, 80);
    const code = sanitizePlainText(input.code, 20).toUpperCase();
    const contactEmail = sanitizePlainText(input.contactEmail, 254).toLowerCase();
    const totalBeds = Number(input.totalBeds);
    const icuBeds = Number(input.icuBeds);

    if (name.length < 3) return { success: false, error: 'Hospital name is required.' };
    if (city.length < 2) return { success: false, error: 'City is required.' };
    if (code.length < 2) return { success: false, error: 'Facility code is required.' };
    if (!validateEmailAddress(contactEmail)) return { success: false, error: 'Valid facility contact email is required.' };
    if (!Number.isFinite(totalBeds) || totalBeds < 1 || icuBeds < 0 || icuBeds > totalBeds) {
      return { success: false, error: 'Bed counts invalid (ICU beds cannot exceed total beds).' };
    }

    const list = this.getHospitals();
    const uniqueCheck = this.validateHospitalNameUnique(name);
    if (!uniqueCheck.valid) {
      return { success: false, error: uniqueCheck.error };
    }
    if (list.some(h => h.code.toUpperCase() === code)) {
      return { success: false, error: `Hospital code "${code}" is already registered.` };
    }

    const now = new Date().toISOString();
    const record: MasterHospitalRecord = {
      id: `hosp-${Date.now().toString(36)}`,
      name,
      city,
      code,
      totalBeds,
      icuBeds,
      contactEmail,
      status: input.status || 'operational',
      createdAt: now,
      updatedAt: now,
    };

    list.unshift(record);
    writeStore(HOSPITALS_KEY, list);
    await persistFirestoreDoc('hospitals', record.id, record as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Registered hospital "${record.name}" (${record.code}) in ${record.city}.`,
    });

    return { success: true, record };
  }

  public async updateHospital(
    actor: MasterAdminActor,
    id: string,
    updates: Partial<Omit<MasterHospitalRecord, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<{ success: boolean; record?: MasterHospitalRecord; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'EDIT_HOSPITAL');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getHospitals();
    const idx = list.findIndex(h => h.id === id);
    if (idx === -1) return { success: false, error: 'Hospital record not found.' };

    if (updates.contactEmail && !validateEmailAddress(updates.contactEmail)) {
      return { success: false, error: 'Invalid facility contact email.' };
    }

    list[idx] = {
      ...list[idx],
      ...(updates.name !== undefined ? { name: sanitizePlainText(updates.name, 140) } : {}),
      ...(updates.city !== undefined ? { city: sanitizePlainText(updates.city, 80) } : {}),
      ...(updates.code !== undefined ? { code: sanitizePlainText(updates.code, 20).toUpperCase() } : {}),
      ...(updates.totalBeds !== undefined ? { totalBeds: Number(updates.totalBeds) } : {}),
      ...(updates.icuBeds !== undefined ? { icuBeds: Number(updates.icuBeds) } : {}),
      ...(updates.contactEmail !== undefined ? { contactEmail: sanitizePlainText(updates.contactEmail, 254).toLowerCase() } : {}),
      ...(updates.status !== undefined ? { status: updates.status } : {}),
      updatedAt: new Date().toISOString(),
    };

    writeStore(HOSPITALS_KEY, list);
    await persistFirestoreDoc('hospitals', list[idx].id, list[idx] as unknown as Record<string, any>);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Updated hospital "${list[idx].name}" (${id}).`,
    });

    return { success: true, record: list[idx] };
  }

  public async deleteHospital(
    actor: MasterAdminActor,
    id: string
  ): Promise<{ success: boolean; error?: string }> {
    const rbacError = await this.enforceMasterRbac(actor, 'DELETE_HOSPITAL');
    if (rbacError) return { success: false, error: rbacError };

    const list = this.getHospitals();
    const target = list.find(h => h.id === id);
    if (!target) return { success: false, error: 'Hospital record not found.' };

    writeStore(HOSPITALS_KEY, list.filter(h => h.id !== id));
    await deleteFirestoreDoc('hospitals', id);

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'warning',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Deleted hospital "${target.name}" (${id}).`,
    });

    return { success: true };
  }

  // -------------------------------------------------------------------------
  // PASSWORD GENERATION & RESET (PATIENTS & DOCTORS)
  // -------------------------------------------------------------------------
  private getPasswordRecords(): ManagedUserPasswordRecord[] {
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(USER_PASSWORDS_KEY);
        if (raw) return JSON.parse(raw);
      } catch {
        // ignore
      }
    }
    return readStore<ManagedUserPasswordRecord[]>(USER_PASSWORDS_KEY, []);
  }

  private savePasswordRecords(records: ManagedUserPasswordRecord[]): void {
    writeStore(USER_PASSWORDS_KEY, records);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(USER_PASSWORDS_KEY, JSON.stringify(records));
      } catch {
        // ignore
      }
    }
  }

  public searchAccountsForPasswordManagement(queryText: string): Array<{
    id: string;
    fullName: string;
    email: string;
    accountType: 'patient' | 'doctor';
    status: string;
    mustChangePassword: boolean;
  }> {
    const q = (queryText || '').trim().toLowerCase();
    const pwRecords = this.getPasswordRecords();
    const all = [
      ...this.getPatients().map((p) => ({
        id: p.id,
        fullName: p.fullName,
        email: p.email,
        accountType: 'patient' as const,
        status: p.status,
      })),
      ...this.getDoctors(false).map((d) => ({
        id: d.id,
        fullName: d.fullName,
        email: d.email,
        accountType: 'doctor' as const,
        status: d.status,
      })),
    ];

    return all
      .filter((acc) => {
        if (!q) return true;
        return (
          acc.id.toLowerCase().includes(q) ||
          acc.email.toLowerCase().includes(q) ||
          acc.fullName.toLowerCase().includes(q)
        );
      })
      .map((acc) => {
        const pw = pwRecords.find(
          (r) => r.accountId === acc.id || r.email.toLowerCase() === acc.email.toLowerCase()
        );
        return {
          ...acc,
          mustChangePassword: Boolean(pw?.mustChangePassword),
        };
      });
  }

  private createCryptographicTempPassword(): string {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const special = '!@#$%^&*';
    const all = upper + lower + digits + special;
    const bytes = new Uint8Array(14);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    const chars = [
      upper[bytes[0] % upper.length],
      lower[bytes[1] % lower.length],
      digits[bytes[2] % digits.length],
      special[bytes[3] % special.length],
    ];
    for (let i = 4; i < 14; i++) {
      chars.push(all[bytes[i] % all.length]);
    }
    return chars.join('');
  }

  public async generateTemporaryPasswordForAccount(
    actor: MasterAdminActor,
    accountIdOrEmail: string
  ): Promise<{
    success: boolean;
    temporaryPassword?: string;
    record?: ManagedUserPasswordRecord;
    error?: string;
  }> {
    const rbacError = await this.enforceMasterRbac(actor, 'GENERATE_TEMP_PASSWORD');
    if (rbacError) return { success: false, error: rbacError };

    const target = this.searchAccountsForPasswordManagement(accountIdOrEmail).find(
      (a) =>
        a.id.toLowerCase() === accountIdOrEmail.trim().toLowerCase() ||
        a.email.toLowerCase() === accountIdOrEmail.trim().toLowerCase()
    );
    if (!target) {
      return { success: false, error: 'Patient or doctor account not found.' };
    }

    const tempPassword = this.createCryptographicTempPassword();
    const { hash: passwordHash, salt: passwordSalt } = await hashPasswordPBKDF2(tempPassword);
    const now = new Date().toISOString();

    const record: ManagedUserPasswordRecord = {
      accountId: target.id,
      email: target.email.toLowerCase(),
      fullName: target.fullName,
      accountType: target.accountType,
      passwordHash,
      passwordSalt,
      mustChangePassword: true,
      updatedAt: now,
      updatedBy: actor.email,
    };

    const records = this.getPasswordRecords().filter(
      (r) => r.accountId !== target.id && r.email.toLowerCase() !== target.email.toLowerCase()
    );
    records.unshift(record);
    this.savePasswordRecords(records);

    await persistFirestoreDoc('mail', `pw-temp-${Date.now().toString(36)}`, {
      to: [record.email],
      message: {
        subject: 'Olmera Healthcare — Temporary Password Issued',
        text: `A Master Admin issued a temporary password for your ${record.accountType} account (${record.accountId}). You will be required to set a new unique password on first login.`,
      },
      sentAt: now,
    });

    await auditLogger.logEvent({
      eventType: 'PASSWORD_RESET',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Generated temporary password for ${target.accountType} account ${target.id} (${target.email}). First-login password change enforced.`,
    });

    return { success: true, temporaryPassword: tempPassword, record };
  }

  public async initiateUserPasswordReset(
    actor: MasterAdminActor,
    accountIdOrEmail: string
  ): Promise<{
    success: boolean;
    resetToken?: string;
    expiresAt?: string;
    error?: string;
  }> {
    const rbacError = await this.enforceMasterRbac(actor, 'INITIATE_USER_PASSWORD_RESET');
    if (rbacError) return { success: false, error: rbacError };

    const target = this.searchAccountsForPasswordManagement(accountIdOrEmail).find(
      (a) =>
        a.id.toLowerCase() === accountIdOrEmail.trim().toLowerCase() ||
        a.email.toLowerCase() === accountIdOrEmail.trim().toLowerCase()
    );
    if (!target) {
      return { success: false, error: 'Patient or doctor account not found.' };
    }

    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    }
    const resetToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3600 * 1000).toISOString();

    const existing = this.getPasswordRecords();
    const idx = existing.findIndex(
      (r) => r.accountId === target.id || r.email.toLowerCase() === target.email.toLowerCase()
    );
    const updatedRecord: ManagedUserPasswordRecord = {
      accountId: target.id,
      email: target.email.toLowerCase(),
      fullName: target.fullName,
      accountType: target.accountType,
      passwordHash: idx !== -1 ? existing[idx].passwordHash : '',
      passwordSalt: idx !== -1 ? existing[idx].passwordSalt : '',
      mustChangePassword: true,
      resetToken,
      resetTokenExpiresAt: expiresAt,
      updatedAt: now.toISOString(),
      updatedBy: actor.email,
    };

    const next = existing.filter(
      (r) => r.accountId !== target.id && r.email.toLowerCase() !== target.email.toLowerCase()
    );
    next.unshift(updatedRecord);
    this.savePasswordRecords(next);

    await persistFirestoreDoc('mail', `pw-reset-${Date.now().toString(36)}`, {
      to: [updatedRecord.email],
      message: {
        subject: 'Olmera Healthcare — Password Reset Instructions',
        text: `A Master Admin initiated a password reset for your ${updatedRecord.accountType} account (${updatedRecord.accountId}). Use reset token ${resetToken} within 1 hour.`,
      },
      sentAt: now.toISOString(),
    });

    await auditLogger.logEvent({
      eventType: 'PASSWORD_RESET',
      status: 'success',
      staffId: actor.staffId,
      email: actor.email,
      role: String(actor.role),
      details: `Initiated password reset for ${target.accountType} account ${target.id} (${target.email}).`,
    });

    return { success: true, resetToken, expiresAt };
  }

  public async verifyManagedPasswordLogin(
    email: string,
    password: string
  ): Promise<{ matched: boolean; mustChangePassword: boolean; accountType?: 'patient' | 'doctor' }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    const record = this.getPasswordRecords().find((r) => r.email.toLowerCase() === cleanEmail);
    if (!record || !record.passwordHash || !record.passwordSalt) {
      return { matched: false, mustChangePassword: false };
    }
    const ok = await verifyPasswordPBKDF2(password, record.passwordHash, record.passwordSalt);
    if (!ok) {
      return { matched: false, mustChangePassword: false };
    }
    return {
      matched: true,
      mustChangePassword: record.mustChangePassword,
      accountType: record.accountType,
    };
  }

  public async completeFirstLoginPasswordChange(
    email: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    const policy = validateHospitalPassword(newPassword);
    if (!policy.valid) {
      return { success: false, error: policy.errors.join(' ') };
    }

    const records = this.getPasswordRecords();
    const idx = records.findIndex((r) => r.email.toLowerCase() === cleanEmail);
    if (idx === -1) {
      return { success: false, error: 'Account password record not found.' };
    }

    if (
      records[idx].passwordHash &&
      records[idx].passwordSalt &&
      (await verifyPasswordPBKDF2(newPassword, records[idx].passwordHash, records[idx].passwordSalt))
    ) {
      return { success: false, error: 'New password must be different from your temporary password.' };
    }

    const { hash: newHash, salt: newSalt } = await hashPasswordPBKDF2(newPassword);
    records[idx] = {
      ...records[idx],
      passwordHash: newHash,
      passwordSalt: newSalt,
      mustChangePassword: false,
      resetToken: undefined,
      resetTokenExpiresAt: undefined,
      updatedAt: new Date().toISOString(),
      updatedBy: cleanEmail,
    };
    this.savePasswordRecords(records);

    await auditLogger.logEvent({
      eventType: 'PASSWORD_RESET',
      status: 'success',
      email: cleanEmail,
      role: records[idx].accountType,
      details: `User ${records[idx].accountId} completed mandatory first-login password change.`,
    });

    return { success: true };
  }
}

export const masterAdminService = new MasterAdminService();

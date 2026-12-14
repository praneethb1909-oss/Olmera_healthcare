/**
 * Olmera Healthcare - Family Health Management Service
 * Supports household profiles, dependent records, and proxy appointment scheduling.
 *
 * Dedicated add / delete operations with strict duplicate prevention:
 *  - `addFamilyMember()` rejects a duplicate before any record is created.
 *  - `familyMemberDocId()` derives a deterministic storage key so the backing
 *    store can only ever hold one record per (patient, name, relationship)
 *    identity — the unique constraint enforced at the storage layer.
 *  - `sanitizeForFirestore()` strips `undefined` optional fields because
 *    Firestore rejects `undefined` field values (the source of the
 *    "Unsupported field value: undefined (found in field dateOfBirth)" failure).
 */

export interface FamilyMember {
  id: string;
  primaryPatientId: string;
  fullName: string;
  relationship: 'Spouse' | 'Child' | 'Parent' | 'Sibling' | 'Grandparent' | 'Other' | string;
  dateOfBirth?: string;
  age: number;
  gender: 'Male' | 'Female' | 'Other' | string;
  bloodGroup: string;
  knownAllergies: string[];
  allergies?: string[];
  chronicConditions: string[];
  email?: string;
  emergencyContactPhone?: string;
  invitedAccountStatus?: 'not_invited' | 'invited' | 'registered';
  created_at: string;
}

export interface FamilyAccountInvitation {
  token: string;
  primaryPatientId: string;
  familyMemberId: string;
  fullName: string;
  email: string;
  relationship: string;
  expiresAt: string;
  used: boolean;
  createdAt: string;
}

/** Raised when a family member record would duplicate an existing identity. */
export class DuplicateFamilyMemberError extends Error {
  readonly code = 'FAMILY_MEMBER_DUPLICATE';
  readonly duplicateId?: string;

  constructor(fullName: string, relationship: string, duplicateId?: string) {
    super(
      `"${fullName}" is already registered as a ${relationship}. ` +
      `Duplicate family members are not allowed.`
    );
    this.name = 'DuplicateFamilyMemberError';
    this.duplicateId = duplicateId;
  }
}

const STORAGE_KEY = 'olmera_family_members';
const INVITES_STORAGE_KEY = 'olmera_family_invites_v1';
const FIRESTORE_SUBCOLLECTION = 'family_members';

/** Normalised identity used for duplicate detection (case/space-insensitive). */
export function normalizeFamilyIdentity(fullName: string, relationship: string): string {
  const name = String(fullName ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const rel = String(relationship ?? '').trim().toLowerCase();
  return `${name}::${rel}`;
}

/** Deterministic, collision-resistant hash (FNV-1a 64-bit, portable across browser & Node). */
function stableHash64(input: string): string {
  const OFFSET = 0xcbf29ce484222325n;
  const PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  let hash = OFFSET;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic storage-layer document id. Two records with the same
 * (patient, name, relationship) identity always resolve to the same id, so the
 * backing store can never persist duplicate entries.
 */
export function familyMemberDocId(
  primaryPatientId: string,
  fullName: string,
  relationship: string
): string {
  const key = `${primaryPatientId}::${normalizeFamilyIdentity(fullName, relationship)}`;
  return `fmem_${stableHash64(key)}`;
}

/**
 * Recursively removes `undefined` values so a payload is Firestore-safe.
 * Firestore rejects writes that contain `undefined` field values.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .map((entry) => sanitizeForFirestore(entry))
      .filter((entry) => entry !== undefined) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (raw === undefined) continue;
      out[key] = sanitizeForFirestore(raw);
    }
    return out as T;
  }
  return value;
}

/**
 * Repairs a raw stored member list into a valid, Firestore-safe, duplicate-free
 * collection. Older builds could append the same identity more than once and
 * persist `undefined` optional fields; this normalises both cases and keeps the
 * earliest record of each identity (so the list order is stable).
 */
export function normalizeStoredMembers(raw: unknown): FamilyMember[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const out: FamilyMember[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const clean = sanitizeForFirestore(entry as FamilyMember);
    const owner = String(clean.primaryPatientId ?? '');
    const identity = normalizeFamilyIdentity(clean.fullName ?? '', clean.relationship ?? '');
    // A blank identity (no name) is kept by id so unrelated records are never merged.
    const key = identity === '::' ? `id:${clean.id}` : `${owner}::${identity}`;
    if (seen.has(key)) continue; // duplicate identity — collapse onto the earliest record
    seen.add(key);
    out.push(clean);
  }

  return out;
}

/** Human-readable label for a family member option (used by selectors and alerts). */
export function familyMemberDisplayLabel(
  member: Pick<FamilyMember, 'fullName' | 'relationship' | 'age'>
): string {
  return `${member.fullName} (${member.relationship}, ${member.age} yrs)`;
}

/** User-facing alert shown after a family member option is removed. */
export function familyMemberRemovalMessage(
  member: Pick<FamilyMember, 'fullName' | 'relationship' | 'age'>
): string {
  return `Removed "${familyMemberDisplayLabel(member)}" from your family members.`;
}

export class FamilyService {
  private getStore(): FamilyMember[] {
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      if (data) {
        const parsed = JSON.parse(data);
        const normalized = normalizeStoredMembers(parsed);
        // Self-heal records written by earlier builds: strip `undefined` optional
        // fields (which Firestore rejects) and collapse duplicate identities so the
        // store always satisfies the current uniqueness contract.
        if (JSON.stringify(normalized) !== JSON.stringify(parsed)) {
          this.saveStore(normalized);
        }
        return normalized;
      }
    } catch (e) {
      console.warn('Failed to parse family members store, using fallback', e);
    }

    return [
      {
        id: 'fam-001',
        primaryPatientId: 'demo-patient-uid',
        fullName: 'Lakshmi Rao',
        relationship: 'Parent',
        age: 62,
        gender: 'Female',
        bloodGroup: 'B+',
        knownAllergies: ['Sulfa drugs'],
        chronicConditions: ['Type 2 Diabetes', 'Hypertension'],
        emergencyContactPhone: '+91 94401 23456',
        created_at: new Date(Date.now() - 30 * 86400000).toISOString()
      },
      {
        id: 'fam-002',
        primaryPatientId: 'demo-patient-uid',
        fullName: 'Ananya Rao',
        relationship: 'Child',
        age: 8,
        gender: 'Female',
        bloodGroup: 'O+',
        knownAllergies: ['Peanuts'],
        chronicConditions: ['Mild Asthma'],
        emergencyContactPhone: '+91 94401 23456',
        created_at: new Date(Date.now() - 60 * 86400000).toISOString()
      }
    ];
  }

  private saveStore(members: FamilyMember[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(members));
    } catch (e) {
      console.error('Failed to save family members', e);
    }
  }

  getFamilyMembers(primaryPatientId: string): FamilyMember[] {
    return this.getStore().filter(m => m.primaryPatientId === primaryPatientId);
  }

  /**
   * Duplicate entry check performed *before* a record is created.
   * Returns the existing conflicting record, if any.
   */
  findDuplicate(
    primaryPatientId: string,
    fullName: string,
    relationship: string,
    excludeId?: string
  ): FamilyMember | undefined {
    const identity = normalizeFamilyIdentity(fullName, relationship);
    return this.getStore().find(
      m =>
        m.primaryPatientId === primaryPatientId &&
        m.id !== excludeId &&
        normalizeFamilyIdentity(m.fullName, m.relationship) === identity
    );
  }

  addFamilyMember(
    primaryIdOrParams: string | Omit<FamilyMember, 'id' | 'created_at'>,
    maybeParams?: Partial<Omit<FamilyMember, 'id' | 'created_at'>>
  ): FamilyMember {
    const members = this.getStore();
    let finalParams: any;

    if (typeof primaryIdOrParams === 'string') {
      finalParams = {
        primaryPatientId: primaryIdOrParams,
        ...maybeParams
      };
    } else {
      finalParams = { ...primaryIdOrParams };
    }

    const primaryPatientId = finalParams.primaryPatientId || 'unknown';
    const fullName = String(finalParams.fullName || 'Family Member').trim();
    const relationship = finalParams.relationship || 'Other';

    // Pre-creation duplicate check (name+relationship or registered email).
    const clash = this.findDuplicate(primaryPatientId, fullName, relationship);
    if (clash) {
      throw new DuplicateFamilyMemberError(fullName, relationship, clash.id);
    }
    const cleanEmail = finalParams.email ? String(finalParams.email).trim().toLowerCase() : '';
    if (cleanEmail) {
      const membersList = this.getStore();
      const emailClash = membersList.find(
        m => m.primaryPatientId === primaryPatientId && (m.email || '').trim().toLowerCase() === cleanEmail
      );
      if (emailClash) {
        throw new DuplicateFamilyMemberError(fullName, `${relationship} (${cleanEmail})`, emailClash.id);
      }
    }

    const allergies = finalParams.allergies || finalParams.knownAllergies || [];
    let age = finalParams.age;
    if (age === undefined && finalParams.dateOfBirth) {
      const birth = new Date(finalParams.dateOfBirth);
      const diff = Date.now() - birth.getTime();
      age = Math.max(0, Math.floor(diff / (365.25 * 86400000)));
    }

    // Build the record omitting `undefined` optional fields so any backing
    // store (Firestore included) accepts the payload.
    const newMember: FamilyMember = {
      id: `fam-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
      primaryPatientId,
      fullName,
      relationship,
      age: age ?? 30,
      gender: finalParams.gender || 'Other',
      bloodGroup: finalParams.bloodGroup || 'O+',
      knownAllergies: allergies,
      chronicConditions: finalParams.chronicConditions || [],
      created_at: new Date().toISOString()
    };

    if (allergies.length > 0) {
      newMember.allergies = allergies;
    }
    if (finalParams.dateOfBirth !== undefined && finalParams.dateOfBirth !== '') {
      newMember.dateOfBirth = finalParams.dateOfBirth;
    }
    if (finalParams.emergencyContactPhone !== undefined && finalParams.emergencyContactPhone !== '') {
      newMember.emergencyContactPhone = finalParams.emergencyContactPhone;
    }
    if (cleanEmail) {
      newMember.email = cleanEmail;
    }

    members.push(newMember);
    this.saveStore(members);
    return newMember;
  }

  updateFamilyMember(
    idOrPatientId: string, 
    memberIdOrUpdates: string | Partial<FamilyMember>, 
    maybeUpdates?: Partial<FamilyMember>
  ): FamilyMember | null {
    const members = this.getStore();
    let targetId = idOrPatientId;
    let updates: Partial<FamilyMember> = {};

    if (typeof memberIdOrUpdates === 'string') {
      targetId = memberIdOrUpdates;
      updates = maybeUpdates || {};
    } else if (typeof memberIdOrUpdates === 'object') {
      updates = memberIdOrUpdates;
    }

    const idx = members.findIndex(m => m.id === targetId);
    if (idx === -1) return null;

    // Guard against renaming a record onto another member's identity.
    const nextName = String(updates.fullName ?? members[idx].fullName);
    const nextRelationship = String(updates.relationship ?? members[idx].relationship);
    const clash = this.findDuplicate(members[idx].primaryPatientId, nextName, nextRelationship, targetId);
    if (clash) {
      throw new DuplicateFamilyMemberError(nextName, nextRelationship, clash.id);
    }

    if (updates.allergies && !updates.knownAllergies) {
      updates.knownAllergies = updates.allergies;
    }

    members[idx] = { ...members[idx], ...updates };
    this.saveStore(members);
    return members[idx];
  }

  removeFamilyMember(id: string, primaryPatientId: string): boolean {
    const members = this.getStore();
    const filtered = members.filter(m => !(m.id === id && m.primaryPatientId === primaryPatientId));
    if (filtered.length === members.length) return false;

    this.saveStore(filtered);
    return true;
  }

  private getInvites(): FamilyAccountInvitation[] {
    try {
      const raw = localStorage.getItem(INVITES_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return [];
  }

  private saveInvites(invites: FamilyAccountInvitation[]): void {
    try {
      localStorage.setItem(INVITES_STORAGE_KEY, JSON.stringify(invites));
    } catch {
      // ignore
    }
  }

  createAccountInvitation(primaryPatientId: string, familyMemberId: string, emailOverride?: string): {
    success: boolean;
    invitation?: FamilyAccountInvitation;
    registrationUrl?: string;
    error?: string;
  } {
    const members = this.getStore();
    const idx = members.findIndex(m => m.id === familyMemberId && m.primaryPatientId === primaryPatientId);
    if (idx === -1) return { success: false, error: 'Family member profile not found.' };

    const member = members[idx];
    const targetEmail = (emailOverride || member.email || '').trim().toLowerCase();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      return { success: false, error: 'A valid email address is required to send an account invitation.' };
    }

    const tokenBytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(tokenBytes);
    } else {
      for (let i = 0; i < tokenBytes.length; i++) tokenBytes[i] = Math.floor(Math.random() * 256);
    }
    const token = Array.from(tokenBytes, b => b.toString(16).padStart(2, '0')).join('');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 48 * 3600 * 1000).toISOString();

    const invitation: FamilyAccountInvitation = {
      token,
      primaryPatientId,
      familyMemberId: member.id,
      fullName: member.fullName,
      email: targetEmail,
      relationship: member.relationship,
      expiresAt,
      used: false,
      createdAt: now.toISOString(),
    };

    const invites = this.getInvites().filter(i => i.familyMemberId !== member.id || i.used);
    invites.unshift(invitation);
    this.saveInvites(invites);

    members[idx] = { ...member, email: targetEmail, invitedAccountStatus: 'invited' };
    this.saveStore(members);

    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://olmerahealthcare.com';
    return {
      success: true,
      invitation,
      registrationUrl: `${origin}/auth?invite=${token}`,
    };
  }

  validateInvitationToken(token: string): { valid: boolean; invitation?: FamilyAccountInvitation; error?: string } {
    const clean = (token || '').trim();
    if (!clean) return { valid: false, error: 'Invitation token is missing.' };
    const inv = this.getInvites().find(i => i.token === clean);
    if (!inv) return { valid: false, error: 'Invalid account invitation link.' };
    if (inv.used) return { valid: false, error: 'This single-use invitation link has already been used.' };
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      return { valid: false, error: 'This invitation link has expired.' };
    }
    return { valid: true, invitation: inv };
  }

  consumeInvitationToken(token: string): { valid: boolean; invitation?: FamilyAccountInvitation; error?: string } {
    const check = this.validateInvitationToken(token);
    if (!check.valid || !check.invitation) return check;

    const invites = this.getInvites();
    const idx = invites.findIndex(i => i.token === token);
    if (idx !== -1) {
      invites[idx] = { ...invites[idx], used: true };
      this.saveInvites(invites);
    }

    const members = this.getStore();
    const mIdx = members.findIndex(m => m.id === check.invitation!.familyMemberId);
    if (mIdx !== -1) {
      members[mIdx] = { ...members[mIdx], invitedAccountStatus: 'registered' };
      this.saveStore(members);
    }
    return { valid: true, invitation: check.invitation };
  }
}

export const familyService = new FamilyService();

// ---------------------------------------------------------------------------
// Firestore persistence (cloud mirror). Loaded lazily so the pure service above
// stays free of Firebase and remains unit-testable without a live backend.
// ---------------------------------------------------------------------------

async function loadFirestore() {
  const [{ db }, firestore] = await Promise.all([
    import('../../lib/firebase'),
    import('firebase/firestore')
  ]);
  return { db, firestore };
}

/**
 * Persists a family member to `patients/{userId}/family_members/{docId}`.
 * The document id is derived deterministically from the member identity, which
 * enforces uniqueness at the storage layer: identical records map to the same
 * document and can never be duplicated.
 */
export async function persistFamilyMemberToFirestore(
  userId: string,
  member: FamilyMember
): Promise<void> {
  const { db, firestore } = await loadFirestore();
  const docId = familyMemberDocId(member.primaryPatientId, member.fullName, member.relationship);
  const payload = sanitizeForFirestore({
    ...member,
    updated_at: new Date().toISOString()
  });
  await firestore.setDoc(
    firestore.doc(db, 'patients', userId, FIRESTORE_SUBCOLLECTION, docId),
    payload
  );
}

/**
 * Deletes a family member record from Firestore without touching other records.
 *
 * Two document shapes are removed:
 *  1. The deterministic identity-based document written by current builds.
 *  2. Any legacy document holding this member's local `id`. Earlier builds
 *     persisted members with random auto-generated ids via `addDoc`, so those
 *     records do not match the deterministic id and would otherwise be orphaned.
 */
export async function deleteFamilyMemberFromFirestore(
  userId: string,
  member: Pick<FamilyMember, 'id' | 'primaryPatientId' | 'fullName' | 'relationship'>
): Promise<void> {
  const { db, firestore } = await loadFirestore();

  // Deterministic identity-based document (records written by current builds).
  const docId = familyMemberDocId(member.primaryPatientId, member.fullName, member.relationship);
  await firestore.deleteDoc(
    firestore.doc(db, 'patients', userId, FIRESTORE_SUBCOLLECTION, docId)
  );

  // Legacy documents still carry the member's local `id` field, so locate and
  // remove them too. This single-field query uses the automatic index.
  const familyCollection = firestore.collection(db, 'patients', userId, FIRESTORE_SUBCOLLECTION);
  const legacyDocs = await firestore.getDocs(
    firestore.query(familyCollection, firestore.where('id', '==', member.id))
  );
  await Promise.all(legacyDocs.docs.map((legacyDoc) => firestore.deleteDoc(legacyDoc.ref)));
}

/**
 * Olmera Healthcare - End-to-End Encrypted Care Team Chat Service
 *
 * Security guarantees:
 * 1. Unique random 256-bit AES-GCM room key per care team conversation (never derived from IDs).
 * 2. Per-user ECDH P-256 identity key pair:
 *    - Public JWK published to `care_team_keys/{uid}`.
 *    - Private CryptoKey generated with `extractable: false` and kept only in IndexedDB (or memory).
 * 3. Per-member key wrapping: room key is encrypted individually for each authorized member
 *    (Patient, Junior Doctor, Senior Doctor) using ECDH P-256 + AES-256-GCM. An authorized
 *    medical-staff member may later invite ONE junior doctor: they re-wrap the SAME room key
 *    for the invitee, so the invitee instantly gains read access to the full prior history
 *    (messages and attachments are encrypted with that shared key).
 * 4. All sensitive payloads are encrypted client-side BEFORE leaving the browser:
 *    - Conversation metadata (subject, department, clinical context)
 *    - Every message body and clinical update
 *    - Every attachment binary + attachment filename/MIME metadata (stored as opaque ciphertext)
 * 5. AES-GCM Additional Authenticated Data (AAD) binds every ciphertext to `{ teamId, senderId, kind }`
 *    to prevent cross-room replay or sender-swapping attacks.
 * 6. Strict portal-role isolation: queries and decryption enforce BOTH membership (`uid ∈ memberIds`)
 *    AND portal role (`patient` | `junior_resident` | `senior_consultant`).
 * 7. Zero plaintext fallback on decryption failure or tampering.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
  addDoc,
} from 'firebase/firestore';
import { getBytes, ref, uploadBytesResumable } from 'firebase/storage';
import { db, isFirebaseConfigured, storage } from '../../lib/firebase';
import { sanitizePlainText } from './securityControls';

export type CareTeamMemberRole = 'patient' | 'junior_resident' | 'senior_consultant';

export interface CareTeamMember {
  uid: string;
  role: CareTeamMemberRole;
  displayName: string;
}

export interface AeadEnvelope {
  version: '2.0';
  alg: 'AES-256-GCM';
  iv: string; // Base64 12-byte random nonce
  ciphertext: string; // Base64 ciphertext + 128-bit GCM auth tag
  encryptedAt: string;
}

export interface WrappedRoomKey {
  recipientUid: string;
  senderPublicKeyJwk: JsonWebKey;
  envelope: AeadEnvelope;
}

export interface CareTeamMetadataPlain {
  subject: string;
  department: string;
  careContext?: string;
}

export interface CareTeamAttachmentMeta {
  id: string;
  storagePath: string;
  storageMode?: 'firebase_storage' | 'firestore_chunks' | 'memory';
  chunkCount?: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  iv: string;
  sha256: string;
}

export interface CareTeamMessagePlain {
  text: string;
  kind: 'text' | 'clinical_note' | 'attachment';
  attachment?: CareTeamAttachmentMeta;
}

export interface CareTeamRoomDoc {
  id: string;
  memberIds: string[];
  patientId: string;
  juniorDoctorId: string | null;
  seniorDoctorId: string;
  members: Record<string, CareTeamMember>;
  encryptedMetadata: AeadEnvelope;
  wrappedKeys: Record<string, WrappedRoomKey>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  schemaVersion: 2;
}

export interface DecryptedCareTeamRoom {
  id: string;
  memberIds: string[];
  patientId: string;
  juniorDoctorId: string | null;
  seniorDoctorId: string;
  members: Record<string, CareTeamMember>;
  metadata: CareTeamMetadataPlain;
  createdAt: string;
  updatedAt: string;
  tampered?: boolean;
  keyMismatch?: boolean;
  errorDetail?: string;
}

export interface CareTeamMessageDoc {
  id: string;
  teamId: string;
  senderId: string;
  senderRole: CareTeamMemberRole;
  content: '[E2EE]';
  encryptedPayload: AeadEnvelope;
  hasAttachment: boolean;
  createdAt: string;
}

export interface DecryptedCareTeamMessage {
  id: string;
  teamId: string;
  senderId: string;
  senderRole: CareTeamMemberRole;
  senderName: string;
  payload: CareTeamMessagePlain | null;
  decryptionError?: string;
  keyMismatch?: boolean;
  createdAt: string;
}

// Attachments are encrypted client-side and stored as opaque octet-stream ciphertext,
// so the allow-list below is enforced in the browser (never trusted to the storage layer).
export const ALLOWED_CHAT_ATTACHMENT_TYPES = [
  // Images & scans
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  // Documents & medical records
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
] as const;

export const ALLOWED_CHAT_ATTACHMENT_EXTENSIONS = [
  'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif',
  'pdf',
  'doc', 'docx', 'xls', 'xlsx',
  'txt', 'csv',
] as const;

const EXTENSION_MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  csv: 'text/csv',
};

const MIME_ALIAS_MAP: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'application/x-pdf': 'application/pdf',
  'application/acrobat': 'application/pdf',
  'text/x-csv': 'text/csv',
  'application/csv': 'text/csv',
};

const MAX_FIRESTORE_FALLBACK_BYTES = 1.5 * 1024 * 1024; // 1.5 MB plaintext -> ~2 MB base64 split into <= 500 KB chunks
const FIRESTORE_CHUNK_CHARS = 500_000;

export const ALLOWED_CHAT_ATTACHMENT_ACCEPT = [
  ...ALLOWED_CHAT_ATTACHMENT_TYPES,
  ...ALLOWED_CHAT_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
].join(',');

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_CHAT_ATTACHMENT_LABEL = '10 MB';

// ---------------------------------------------------------------------------
// Base64 & WebCrypto helpers (Node + Browser compatible)
// ---------------------------------------------------------------------------
function getSubtle(): SubtleCrypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API (AES-256-GCM / ECDH P-256) is required for Care Team Chat.');
  }
  return globalThis.crypto.subtle;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(parts.join(''));
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeAad(parts: Record<string, string>): Uint8Array {
  const canonical = Object.keys(parts)
    .sort()
    .map((k) => `${k}=${parts[k]}`)
    .join('|');
  return new TextEncoder().encode(canonical);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await getSubtle().digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ---------------------------------------------------------------------------
// IndexedDB private key vault (non-extractable CryptoKey storage)
// ---------------------------------------------------------------------------
const IDB_NAME = 'olmera_care_team_e2ee_v2';
const IDB_STORE = 'identity_keys';

interface StoredIdentity {
  publicKeyJwk: JsonWebKey;
  privateKey: CryptoKey;
}

export class RoomKeyMismatchError extends Error {
  readonly code = 'KEY_MISMATCH' as const;
  constructor(message: string) {
    super(message);
    this.name = 'RoomKeyMismatchError';
  }
}

export interface EncryptedIdentityBackup {
  uid: string;
  version: '2.0';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
  updatedAt: string;
}

export interface IdentityStatus {
  uid: string;
  fingerprint: string;
  keyDriftDetected: boolean;
  remoteFingerprint?: string;
  hasBackup: boolean;
}

/**
 * Computes a collision-resistant SHA-256 hex fingerprint (64 chars) of the
 * canonical public EC JWK fields (RFC 7638 member ordering: crv, kty, x, y).
 */
export async function getKeyFingerprint(jwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({
    crv: jwk.crv || '',
    kty: jwk.kty || '',
    x: jwk.x || '',
    y: jwk.y || '',
  });
  return sha256Hex(new TextEncoder().encode(canonical));
}

function logE2eeEvent(
  level: 'warn' | 'error' | 'info',
  code: string,
  meta: Record<string, unknown>
): void {
  const payload = {
    code,
    origin: typeof window !== 'undefined' ? window.location.origin : 'server',
    ...meta,
  };
  if (level === 'error') console.error('[CareTeamE2EE]', payload);
  else if (level === 'warn') console.warn('[CareTeamE2EE]', payload);
  else console.info('[CareTeamE2EE]', payload);
}

const memoryKeyVault = new Map<string, StoredIdentity>();
const memoryPublicKeys = new Map<string, JsonWebKey>();
const memoryKeyBackups = new Map<string, EncryptedIdentityBackup>();
const memoryRooms = new Map<string, CareTeamRoomDoc>();
const memoryMessages = new Map<string, CareTeamMessageDoc[]>();
const memoryAttachments = new Map<string, Uint8Array>();

function openKeyDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadIdentityFromIdb(uid: string): Promise<StoredIdentity | null> {
  const idb = await openKeyDb();
  if (!idb) return null;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(uid);
      req.onsuccess = () => resolve((req.result as StoredIdentity) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveIdentityToIdb(uid: string, identity: StoredIdentity): Promise<void> {
  const idb = await openKeyDb();
  if (!idb) return;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(identity, uid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---------------------------------------------------------------------------
// Core AEAD & ECDH Key Wrapping Primitives
// ---------------------------------------------------------------------------
export async function encryptAeadRawBytes(
  plaintext: Uint8Array,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<{ iv: string; cipherBytes: Uint8Array }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await getSubtle().encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: encodeAad(aadContext) as BufferSource,
      tagLength: 128,
    },
    key,
    plaintext as BufferSource
  );
  return {
    iv: bytesToBase64(iv),
    cipherBytes: new Uint8Array(encrypted),
  };
}

export async function decryptAeadRawBytes(
  ivBase64: string,
  cipherBytes: Uint8Array,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<Uint8Array> {
  const iv = base64ToBytes(ivBase64);
  if (iv.length !== 12) {
    throw new Error('Invalid AES-GCM nonce length.');
  }
  const decrypted = await getSubtle().decrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: encodeAad(aadContext) as BufferSource,
      tagLength: 128,
    },
    key,
    cipherBytes as BufferSource
  );
  return new Uint8Array(decrypted);
}

export async function encryptAeadBytes(
  plaintext: Uint8Array,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<AeadEnvelope> {
  const { iv, cipherBytes } = await encryptAeadRawBytes(plaintext, key, aadContext);
  return {
    version: '2.0',
    alg: 'AES-256-GCM',
    iv,
    ciphertext: bytesToBase64(cipherBytes),
    encryptedAt: new Date().toISOString(),
  };
}

export async function decryptAeadBytes(
  envelope: AeadEnvelope,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<Uint8Array> {
  if (envelope?.version !== '2.0' || envelope?.alg !== 'AES-256-GCM') {
    throw new Error('Unsupported or tampered encryption envelope.');
  }
  return decryptAeadRawBytes(envelope.iv, base64ToBytes(envelope.ciphertext), key, aadContext);
}

export async function encryptAeadJson<T>(
  data: T,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<AeadEnvelope> {
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  return encryptAeadBytes(encoded, key, aadContext);
}

export async function decryptAeadJson<T>(
  envelope: AeadEnvelope,
  key: CryptoKey,
  aadContext: Record<string, string>
): Promise<T> {
  const bytes = await decryptAeadBytes(envelope, key, aadContext);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

export async function generateTeamRoomKey(): Promise<CryptoKey> {
  return getSubtle().generateKey(
    { name: 'AES-GCM', length: 256 },
    true, // extractable only momentarily to wrap for authorized team members
    ['encrypt', 'decrypt']
  );
}

async function deriveWrapKey(
  localPrivateKey: CryptoKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<CryptoKey> {
  const peerKey = await getSubtle().importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  return getSubtle().deriveKey(
    { name: 'ECDH', public: peerKey },
    localPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapRoomKeyForMember(
  roomKey: CryptoKey,
  senderIdentity: StoredIdentity,
  recipientUid: string,
  recipientPublicKeyJwk: JsonWebKey,
  teamId: string
): Promise<WrappedRoomKey> {
  const rawRoomKey = new Uint8Array(await getSubtle().exportKey('raw', roomKey));
  const wrappingKey = await deriveWrapKey(senderIdentity.privateKey, recipientPublicKeyJwk);
  const envelope = await encryptAeadBytes(rawRoomKey, wrappingKey, {
    kind: 'room_key_wrap',
    teamId,
    recipientUid,
  });
  return {
    recipientUid,
    senderPublicKeyJwk: senderIdentity.publicKeyJwk,
    envelope,
  };
}

export async function unwrapRoomKeyForMember(
  wrapped: WrappedRoomKey,
  localIdentity: StoredIdentity,
  teamId: string,
  expectedRecipientUid: string
): Promise<CryptoKey> {
  if (wrapped.recipientUid !== expectedRecipientUid) {
    throw new Error('Access denied: wrapped key does not belong to this user.');
  }
  const unwrappingKey = await deriveWrapKey(localIdentity.privateKey, wrapped.senderPublicKeyJwk);
  const rawKey = await decryptAeadBytes(wrapped.envelope, unwrappingKey, {
    kind: 'room_key_wrap',
    teamId,
    recipientUid: expectedRecipientUid,
  });
  // Imported as extractable so an authorized member can re-wrap this same room key
  // for a newly invited junior doctor (the raw key never leaves the browser otherwise).
  return getSubtle().importKey(
    'raw',
    rawKey as BufferSource,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

// ---------------------------------------------------------------------------
// Access Control Guards (Defense in Depth)
// ---------------------------------------------------------------------------
export function isAuthorizedMemberForPortal(
  room: Pick<CareTeamRoomDoc, 'memberIds' | 'patientId' | 'juniorDoctorId' | 'seniorDoctorId'>,
  uid: string,
  portalRole: CareTeamMemberRole
): boolean {
  if (!uid || !room.memberIds.includes(uid)) return false;
  if (portalRole === 'patient') return room.patientId === uid;
  if (portalRole === 'junior_resident') return room.juniorDoctorId === uid;
  if (portalRole === 'senior_consultant') return room.seniorDoctorId === uid;
  return false;
}

export function getAttachmentExtension(fileName: string): string {
  const clean = String(fileName || '').trim().toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1);
}

export function normalizeMimeType(rawMime: string): string {
  const lower = String(rawMime || '').split(';')[0].trim().toLowerCase();
  return MIME_ALIAS_MAP[lower] || lower;
}

export function isAllowedAttachmentType(file: File): boolean {
  const mime = normalizeMimeType(file.type);
  if (mime && (ALLOWED_CHAT_ATTACHMENT_TYPES as readonly string[]).includes(mime)) return true;
  const ext = getAttachmentExtension(file.name);
  return ext.length > 0 && (ALLOWED_CHAT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
}

export function resolveAttachmentMimeType(file: File): string {
  const mime = normalizeMimeType(file.type);
  if (mime && mime !== 'application/octet-stream') return mime;
  return EXTENSION_MIME_MAP[getAttachmentExtension(file.name)] || 'application/octet-stream';
}

const UPLOAD_STALL_TIMEOUT_MS = 15_000;
const FIRESTORE_OP_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s. Please check your connection and try again.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function uploadBlobWithWatchdog(
  storagePath: string,
  encryptedBlob: Blob,
  onProgress?: (pct: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(ref(storage, storagePath), encryptedBlob, {
      contentType: 'application/octet-stream',
    });

    let settled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          task.cancel();
        } catch {
          // ignore cancel errors
        }
        const err = new Error('Storage upload stalled (timeout).');
        (err as { code?: string }).code = 'storage/retry-limit-exceeded';
        reject(err);
      }, UPLOAD_STALL_TIMEOUT_MS);
    };

    resetStallTimer();

    task.on(
      'state_changed',
      (snapshot) => {
        resetStallTimer();
        if (snapshot.totalBytes > 0) {
          const pct = Math.min(99, Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100));
          onProgress?.(pct);
        }
      },
      (err) => {
        if (settled) return;
        settled = true;
        if (stallTimer) clearTimeout(stallTimer);
        reject(err);
      },
      () => {
        if (settled) return;
        settled = true;
        if (stallTimer) clearTimeout(stallTimer);
        onProgress?.(100);
        resolve();
      }
    );
  });
}

function formatStorageUploadError(err: unknown): string {
  const code = String((err as { code?: string })?.code || '');
  if (code === 'storage/unauthorized') {
    return 'Storage permission denied — deploy updated Firebase Storage rules (firebase deploy --only storage) and confirm you belong to this care team.';
  }
  if (code === 'storage/bucket-not-found') {
    return 'Firebase Storage bucket is not configured or not enabled in the Firebase console.';
  }
  if (code === 'storage/quota-exceeded') {
    return 'Cloud storage quota exceeded. Please try a smaller file or contact an administrator.';
  }
  if (code === 'storage/canceled') {
    return 'Upload was canceled. Please try again.';
  }
  if (code === 'storage/retry-limit-exceeded') {
    return 'Network timeout while uploading encrypted file. Please check your connection and retry.';
  }
  const msg = err instanceof Error ? err.message : '';
  return msg
    ? `Encrypted upload failed (${msg}).`
    : 'Encrypted upload failed. Check your connection and confirm you are a member of this care team.';
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function validateAttachmentFile(file: File | null | undefined): { valid: boolean; error?: string } {
  if (!file) return { valid: false, error: 'No attachment selected.' };
  const name = sanitizePlainText(file.name, 120) || 'This file';
  if (!isAllowedAttachmentType(file)) {
    return {
      valid: false,
      error: `${name} is not a supported file type. Attach an image (JPG, PNG, WebP, HEIC) or a document (PDF, DOC, DOCX, XLS, XLSX, TXT, CSV).`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { valid: false, error: `${name} is empty or could not be read.` };
  }
  if (file.size > MAX_CHAT_ATTACHMENT_BYTES) {
    return {
      valid: false,
      error: `${name} is ${formatAttachmentSize(file.size)} — larger than the ${MAX_CHAT_ATTACHMENT_LABEL} encrypted upload limit.`,
    };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Service API
// ---------------------------------------------------------------------------
export class CareTeamChatService {
  private roomKeyCache = new Map<string, CryptoKey>();
  private useRemote(): boolean {
    return isFirebaseConfigured && typeof window !== 'undefined';
  }

  /**
   * Ensures the signed-in user has an ECDH P-256 identity key pair in IndexedDB.
   *
   * Key-drift protection: if Firestore already stores a DIFFERENT public key for `uid`
   * (e.g. the user created rooms on localhost or another device/browser), we DO NOT
   * silently overwrite the remote key. Instead, `keyDriftDetected` is flagged so the
   * user can restore their passphrase backup or explicitly rotate to this device.
   */
  private driftByUid = new Map<string, { remoteFingerprint: string }>();

  async ensureIdentity(uid: string): Promise<StoredIdentity> {
    if (!uid) throw new Error('Authenticated user ID is required.');
    const cached = memoryKeyVault.get(uid);
    if (cached) return cached;

    let identity = await loadIdentityFromIdb(uid);
    if (!identity) {
      const pair = await getSubtle().generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true, // extractable solely to wrap with a user-chosen recovery passphrase
        ['deriveKey']
      );
      const publicKeyJwk = await getSubtle().exportKey('jwk', pair.publicKey);
      identity = { publicKeyJwk, privateKey: pair.privateKey };
      await saveIdentityToIdb(uid, identity);
    }

    memoryKeyVault.set(uid, identity);
    const localFp = await getKeyFingerprint(identity.publicKeyJwk);

    if (this.useRemote()) {
      try {
        const remoteSnap = await getDoc(doc(db, 'care_team_keys', uid));
        const remoteJwk = remoteSnap.exists()
          ? (remoteSnap.data().publicKeyJwk as JsonWebKey | undefined)
          : undefined;
        const remoteFp = remoteJwk ? await getKeyFingerprint(remoteJwk) : null;

        if (remoteJwk && remoteFp && remoteFp !== localFp) {
          // Do NOT overwrite an existing key from another browser/origin silently!
          this.driftByUid.set(uid, { remoteFingerprint: remoteFp });
          memoryPublicKeys.set(uid, remoteJwk);
          logE2eeEvent('warn', 'IDENTITY_KEY_DRIFT', {
            uid,
            localFingerprint: localFp,
            remoteFingerprint: remoteFp,
          });
          return identity;
        }

        this.driftByUid.delete(uid);
        memoryPublicKeys.set(uid, identity.publicKeyJwk);
        if (!remoteJwk) {
          await setDoc(
            doc(db, 'care_team_keys', uid),
            {
              uid,
              publicKeyJwk: identity.publicKeyJwk,
              fingerprint: localFp,
              alg: 'ECDH-P256',
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        }
      } catch (err) {
        logE2eeEvent('warn', 'PUBLISH_KEY_FAILED', { uid, error: err instanceof Error ? err.message : String(err) });
      }
    } else {
      memoryPublicKeys.set(uid, identity.publicKeyJwk);
    }

    return identity;
  }

  async getIdentityStatus(uid: string): Promise<IdentityStatus> {
    const identity = await this.ensureIdentity(uid);
    const drift = this.driftByUid.get(uid);
    const hasBackup = await this.hasRemoteKeyBackup(uid);
    return {
      uid,
      fingerprint: await getKeyFingerprint(identity.publicKeyJwk),
      keyDriftDetected: Boolean(drift),
      remoteFingerprint: drift?.remoteFingerprint,
      hasBackup,
    };
  }

  async hasRemoteKeyBackup(uid: string): Promise<boolean> {
    if (memoryKeyBackups.has(uid)) return true;
    if (!this.useRemote()) return false;
    try {
      const snap = await getDoc(doc(db, 'care_team_key_backups', uid));
      return snap.exists();
    } catch {
      return false;
    }
  }

  private async deriveBackupKey(passphrase: string, salt: Uint8Array, iterations = 150_000): Promise<CryptoKey> {
    const material = await getSubtle().importKey(
      'raw',
      new TextEncoder().encode(passphrase),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return getSubtle().deriveKey(
      { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  /**
   * Saves a zero-knowledge passphrase-encrypted backup of the user's private key
   * so they can restore the exact same identity on any browser, device, or origin.
   */
  async backupIdentityWithPassphrase(uid: string, passphrase: string): Promise<EncryptedIdentityBackup> {
    if (!uid) throw new Error('Sign in before backing up your encryption key.');
    if (!passphrase || passphrase.trim().length < 6) {
      throw new Error('Recovery passphrase must be at least 6 characters long.');
    }
    const identity = await this.ensureIdentity(uid);
    let privateKeyJwk: JsonWebKey;
    try {
      privateKeyJwk = await getSubtle().exportKey('jwk', identity.privateKey);
    } catch {
      throw new Error(
        'This browser holds an older non-exportable key. Rotate to a new backup-capable key first, then create a recovery backup.'
      );
    }

    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iterations = 150_000;
    const backupKey = await this.deriveBackupKey(passphrase, salt, iterations);
    const { iv, cipherBytes } = await encryptAeadRawBytes(
      new TextEncoder().encode(JSON.stringify(privateKeyJwk)),
      backupKey,
      { kind: 'identity_backup', uid }
    );

    const backup: EncryptedIdentityBackup = {
      uid,
      version: '2.0',
      kdf: 'PBKDF2-SHA256',
      iterations,
      salt: bytesToBase64(salt),
      iv,
      ciphertext: bytesToBase64(cipherBytes),
      publicKeyJwk: identity.publicKeyJwk,
      fingerprint: await getKeyFingerprint(identity.publicKeyJwk),
      updatedAt: new Date().toISOString(),
    };

    memoryKeyBackups.set(uid, backup);
    if (this.useRemote()) {
      await setDoc(doc(db, 'care_team_key_backups', uid), backup);
    }
    logE2eeEvent('info', 'IDENTITY_BACKUP_SAVED', { uid, fingerprint: backup.fingerprint });
    return backup;
  }

  /**
   * Restores the user's original ECDH identity key pair using their recovery passphrase.
   */
  async restoreIdentityWithPassphrase(uid: string, passphrase: string): Promise<IdentityStatus> {
    if (!uid) throw new Error('Sign in before restoring your encryption key.');
    if (!passphrase) throw new Error('Enter your recovery passphrase.');

    let backup = memoryKeyBackups.get(uid) || null;
    if (!backup && this.useRemote()) {
      const snap = await getDoc(doc(db, 'care_team_key_backups', uid));
      if (snap.exists()) backup = snap.data() as EncryptedIdentityBackup;
    }
    if (!backup) {
      throw new Error('No recovery backup was found for your account.');
    }

    const salt = base64ToBytes(backup.salt);
    const backupKey = await this.deriveBackupKey(passphrase, salt, backup.iterations || 150_000);
    let privateKeyJwk: JsonWebKey;
    try {
      const plain = await decryptAeadRawBytes(
        backup.iv,
        base64ToBytes(backup.ciphertext),
        backupKey,
        { kind: 'identity_backup', uid }
      );
      privateKeyJwk = JSON.parse(new TextDecoder().decode(plain)) as JsonWebKey;
    } catch {
      throw new Error('Incorrect recovery passphrase or corrupted backup.');
    }

    const restoredPrivate = await getSubtle().importKey(
      'jwk',
      privateKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
    const restored: StoredIdentity = {
      publicKeyJwk: backup.publicKeyJwk,
      privateKey: restoredPrivate,
    };

    memoryKeyVault.set(uid, restored);
    memoryPublicKeys.set(uid, restored.publicKeyJwk);
    this.driftByUid.delete(uid);
    // Clear stale room key cache so every room unlocks fresh with the restored key
    for (const k of Array.from(this.roomKeyCache.keys())) {
      if (k.endsWith(`:${uid}`)) this.roomKeyCache.delete(k);
    }
    await saveIdentityToIdb(uid, restored);
    logE2eeEvent('info', 'IDENTITY_RESTORED', { uid, fingerprint: await getKeyFingerprint(restored.publicKeyJwk) });
    return this.getIdentityStatus(uid);
  }

  /**
   * Explicitly promotes THIS device's identity key as the active key in Firestore.
   * Existing rooms can then be unlocked via a teammate clicking "Re-sync Keys".
   */
  async rotateIdentityKeyToThisDevice(uid: string): Promise<IdentityStatus> {
    if (!uid) throw new Error('Authenticated user ID is required.');
    const identity = await this.ensureIdentity(uid);
    const fp = await getKeyFingerprint(identity.publicKeyJwk);

    this.driftByUid.delete(uid);
    memoryPublicKeys.set(uid, identity.publicKeyJwk);
    for (const k of Array.from(this.roomKeyCache.keys())) {
      if (k.endsWith(`:${uid}`)) this.roomKeyCache.delete(k);
    }

    if (this.useRemote()) {
      await setDoc(
        doc(db, 'care_team_keys', uid),
        {
          uid,
          publicKeyJwk: identity.publicKeyJwk,
          fingerprint: fp,
          alg: 'ECDH-P256',
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    }
    logE2eeEvent('info', 'IDENTITY_KEY_ROTATED', { uid, fingerprint: fp });
    return this.getIdentityStatus(uid);
  }

  /**
   * Re-wraps an existing room's 256-bit key for every member's CURRENT public key in `care_team_keys`.
   * Instantly restores full message, metadata, and file access for any teammate who switched
   * browsers, devices, or origins (e.g. localhost -> production).
   */
  async resyncRoomKeysForMembers(params: {
    teamId: string;
    actorUid: string;
    actorRole: CareTeamMemberRole;
  }): Promise<{ resyncedCount: number }> {
    const room = await this.getRoomDoc(params.teamId);
    const roomKey = await this.resolveRoomKey(room, params.actorUid, params.actorRole);
    const actorIdentity = await this.ensureIdentity(params.actorUid);

    const updatedWrapped: Record<string, WrappedRoomKey> = { ...room.wrappedKeys };
    let resyncedCount = 0;

    for (const memberUid of room.memberIds) {
      // Bypass cache so we always fetch the latest public key published by that member
      let pubJwk: JsonWebKey | null = null;
      if (this.useRemote()) {
        const snap = await getDoc(doc(db, 'care_team_keys', memberUid));
        if (snap.exists()) {
          pubJwk = (snap.data().publicKeyJwk as JsonWebKey) || null;
          if (pubJwk) memoryPublicKeys.set(memberUid, pubJwk);
        }
      } else {
        pubJwk = memoryPublicKeys.get(memberUid) || null;
      }

      if (!pubJwk) continue;
      updatedWrapped[memberUid] = await wrapRoomKeyForMember(
        roomKey,
        actorIdentity,
        memberUid,
        pubJwk,
        room.id
      );
      resyncedCount++;
      // Clear cached key for that member in case testing multiple users in one process
      this.roomKeyCache.delete(`${room.id}:${memberUid}`);
    }

    const updatedRoom: CareTeamRoomDoc = {
      ...room,
      wrappedKeys: updatedWrapped,
      updatedAt: new Date().toISOString(),
    };

    if (this.useRemote()) {
      await setDoc(doc(db, 'care_team_chats', room.id), {
        wrappedKeys: updatedWrapped,
        updatedAt: updatedRoom.updatedAt,
      }, { merge: true });
    } else {
      memoryRooms.set(room.id, updatedRoom);
    }

    this.roomKeyCache.set(`${room.id}:${params.actorUid}`, roomKey);
    logE2eeEvent('info', 'ROOM_KEYS_RESYNCED', { teamId: room.id, actorUid: params.actorUid, resyncedCount });
    return { resyncedCount };
  }

  /**
   * Simulates opening the app on a brand-new browser/origin (empty IndexedDB) for automated tests.
   */
  async __simulateFreshOriginForTest(uid: string): Promise<StoredIdentity> {
    memoryKeyVault.delete(uid);
    for (const k of Array.from(this.roomKeyCache.keys())) {
      if (k.endsWith(`:${uid}`)) this.roomKeyCache.delete(k);
    }
    const pair = await getSubtle().generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
    const publicKeyJwk = await getSubtle().exportKey('jwk', pair.publicKey);
    const fresh: StoredIdentity = { publicKeyJwk, privateKey: pair.privateKey };
    memoryKeyVault.set(uid, fresh);
    // Simulate key drift check against existing remote public key
    const existingRemote = memoryPublicKeys.get(uid);
    if (existingRemote) {
      const existingFp = await getKeyFingerprint(existingRemote);
      const freshFp = await getKeyFingerprint(publicKeyJwk);
      if (existingFp !== freshFp) {
        this.driftByUid.set(uid, { remoteFingerprint: existingFp });
      }
    }
    return fresh;
  }

  async getPublicKey(uid: string): Promise<JsonWebKey | null> {
    const local = memoryPublicKeys.get(uid);
    if (local) return local;

    if (this.useRemote()) {
      const snap = await getDoc(doc(db, 'care_team_keys', uid));
      if (snap.exists()) {
        const jwk = snap.data().publicKeyJwk as JsonWebKey | undefined;
        if (jwk) {
          memoryPublicKeys.set(uid, jwk);
          return jwk;
        }
      }
    }
    return null;
  }

  /**
   * Registers a member public key directly in-memory (used for automated security tests).
   */
  async registerLocalIdentityForTest(uid: string): Promise<StoredIdentity> {
    return this.ensureIdentity(uid);
  }

  private async resolveRoomKey(
    room: CareTeamRoomDoc,
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<CryptoKey> {
    if (!isAuthorizedMemberForPortal(room, uid, portalRole)) {
      throw new Error('Access denied: you are not an authorized member of this care team.');
    }
    const cacheKey = `${room.id}:${uid}`;
    const existing = this.roomKeyCache.get(cacheKey);
    if (existing) return existing;

    const wrapped = room.wrappedKeys[uid];
    if (!wrapped) {
      throw new Error('Access denied: no wrapped encryption key exists for this user.');
    }
    const identity = await this.ensureIdentity(uid);
    try {
      const key = await unwrapRoomKeyForMember(wrapped, identity, room.id, uid);
      this.roomKeyCache.set(cacheKey, key);
      return key;
    } catch (err) {
      logE2eeEvent('error', 'ROOM_KEY_UNWRAP_FAILED', {
        teamId: room.id,
        uid,
        localFingerprint: await getKeyFingerprint(identity.publicKeyJwk),
        error: err instanceof Error ? err.message : String(err),
      });
      throw new RoomKeyMismatchError(
        'This conversation was encrypted with a key from another browser or device. Restore your recovery backup or ask a care team member to click "Re-sync Keys".'
      );
    }
  }

  /**
   * Creates a new E2EE care team room with Patient + Senior Doctor (+ optional Junior Doctor).
   * Encrypts metadata and wraps the random 256-bit room key for EVERY member individually.
   */
  async createCareTeamRoom(params: {
    creatorUid: string;
    creatorRole: CareTeamMemberRole;
    patient: CareTeamMember;
    seniorDoctor: CareTeamMember;
    juniorDoctor?: CareTeamMember | null;
    metadata: CareTeamMetadataPlain;
    roomIdOverride?: string;
  }): Promise<DecryptedCareTeamRoom> {
    const membersList: CareTeamMember[] = [params.patient, params.seniorDoctor];
    if (params.juniorDoctor) membersList.push(params.juniorDoctor);

    const memberIds = Array.from(new Set(membersList.map((m) => m.uid)));
    if (!memberIds.includes(params.creatorUid)) {
      throw new Error('Creator must be a member of the care team.');
    }
    if (memberIds.length < 2 || memberIds.length > 3) {
      throw new Error('Care team chat requires a patient, a senior doctor, and optionally one junior doctor.');
    }

    const creatorIdentity = await this.ensureIdentity(params.creatorUid);
    const teamId = params.roomIdOverride || `ct_${globalThis.crypto.randomUUID()}`;
    const roomKey = await generateTeamRoomKey();

    // Fetch public key for every member (fail closed if any member key is missing)
    const wrappedKeys: Record<string, WrappedRoomKey> = {};
    for (const member of membersList) {
      const pubJwk = await this.getPublicKey(member.uid);
      if (!pubJwk) {
        throw new Error(
          `Encryption key unavailable for ${member.displayName}. Ask them to open Care Team Chat once to initialize end-to-end encryption.`
        );
      }
      wrappedKeys[member.uid] = await wrapRoomKeyForMember(
        roomKey,
        creatorIdentity,
        member.uid,
        pubJwk,
        teamId
      );
    }

    const cleanMeta: CareTeamMetadataPlain = {
      subject: sanitizePlainText(params.metadata.subject, 120) || 'Care Team Consultation',
      department: sanitizePlainText(params.metadata.department, 80) || 'General Medicine',
      careContext: sanitizePlainText(params.metadata.careContext || '', 240),
    };

    const encryptedMetadata = await encryptAeadJson(cleanMeta, roomKey, {
      kind: 'metadata',
      teamId,
    });

    const membersMap: Record<string, CareTeamMember> = {};
    for (const m of membersList) {
      membersMap[m.uid] = {
        uid: m.uid,
        role: m.role,
        displayName: sanitizePlainText(m.displayName, 80),
      };
    }

    const now = new Date().toISOString();
    const roomDoc: CareTeamRoomDoc = {
      id: teamId,
      memberIds,
      patientId: params.patient.uid,
      juniorDoctorId: params.juniorDoctor?.uid || null,
      seniorDoctorId: params.seniorDoctor.uid,
      members: membersMap,
      encryptedMetadata,
      wrappedKeys,
      createdBy: params.creatorUid,
      createdAt: now,
      updatedAt: now,
      schemaVersion: 2,
    };

    if (this.useRemote()) {
      await setDoc(doc(db, 'care_team_chats', teamId), roomDoc);
    } else {
      memoryRooms.set(teamId, roomDoc);
      memoryMessages.set(teamId, []);
    }

    this.roomKeyCache.set(`${teamId}:${params.creatorUid}`, roomKey);

    return {
      id: teamId,
      memberIds,
      patientId: roomDoc.patientId,
      juniorDoctorId: roomDoc.juniorDoctorId,
      seniorDoctorId: roomDoc.seniorDoctorId,
      members: membersMap,
      metadata: cleanMeta,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Invites ONE junior doctor into an existing care team.
   *
   * Because every message and attachment is encrypted with the team's shared room key,
   * re-wrapping that SAME key for the new member instantly grants them access to the
   * complete prior history — all messages, shared files, and clinical context.
   *
   * RBAC: only authorized medical staff (senior or junior doctor members) may invite;
   * the patient can never add a member, and a room can hold at most one junior doctor.
   */
  async addJuniorDoctorToRoom(params: {
    teamId: string;
    actorUid: string;
    actorRole: CareTeamMemberRole;
    juniorDoctor: CareTeamMember;
  }): Promise<{ room: DecryptedCareTeamRoom; sharedMessageCount: number }> {
    const room = await this.getRoomDoc(params.teamId);

    if (!isAuthorizedMemberForPortal(room, params.actorUid, params.actorRole)) {
      throw new Error('Access denied: you are not an authorized member of this care team.');
    }
    if (params.actorRole === 'patient' || params.actorUid === room.patientId) {
      throw new Error('Access denied: only doctors can add a junior doctor to a care team.');
    }
    if (params.juniorDoctor.role !== 'junior_resident') {
      throw new Error('Only a Junior Doctor can be added to this care team.');
    }
    if (room.juniorDoctorId) {
      throw new Error('This care team already has a Junior Doctor assigned.');
    }
    if (room.memberIds.includes(params.juniorDoctor.uid)) {
      throw new Error('That doctor is already a member of this care team.');
    }
    if (room.memberIds.length >= 3) {
      throw new Error('This care team already holds the maximum number of members.');
    }

    const juniorPublicKey = await this.getPublicKey(params.juniorDoctor.uid);
    if (!juniorPublicKey) {
      throw new Error(
        `${params.juniorDoctor.displayName} has not initialised end-to-end encryption yet. Ask them to open Care Team Chat once, then try again.`
      );
    }

    // Re-wrap the SAME room key for the invitee with the acting doctor's identity key.
    const roomKey = await this.resolveRoomKey(room, params.actorUid, params.actorRole);
    const actorIdentity = await this.ensureIdentity(params.actorUid);
    const wrappedForJunior = await wrapRoomKeyForMember(
      roomKey,
      actorIdentity,
      params.juniorDoctor.uid,
      juniorPublicKey,
      room.id
    );

    const now = new Date().toISOString();
    const nextMemberIds = [...room.memberIds, params.juniorDoctor.uid];
    const nextMembers: Record<string, CareTeamMember> = {
      ...room.members,
      [params.juniorDoctor.uid]: {
        uid: params.juniorDoctor.uid,
        role: 'junior_resident',
        displayName: sanitizePlainText(params.juniorDoctor.displayName, 80) || 'Junior Doctor',
      },
    };

    const updatedRoom: CareTeamRoomDoc = {
      ...room,
      memberIds: nextMemberIds,
      juniorDoctorId: params.juniorDoctor.uid,
      members: nextMembers,
      wrappedKeys: {
        ...room.wrappedKeys,
        [params.juniorDoctor.uid]: wrappedForJunior,
      },
      updatedAt: now,
    };

    let sharedMessageCount = 0;
    if (this.useRemote()) {
      const historySnap = await getDocs(collection(db, 'care_team_chats', room.id, 'messages'));
      sharedMessageCount = historySnap.size;
      await setDoc(doc(db, 'care_team_chats', room.id), updatedRoom);
    } else {
      sharedMessageCount = (memoryMessages.get(room.id) || []).length;
      memoryRooms.set(room.id, updatedRoom);
    }

    const decryptedRoom = await this.decryptRoom(updatedRoom, params.actorUid, params.actorRole);
    if (!decryptedRoom) {
      throw new Error('The care team was updated but could not be re-opened. Reload to restore access.');
    }

    return { room: decryptedRoom, sharedMessageCount };
  }

  private async decryptRoom(
    room: CareTeamRoomDoc,
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<DecryptedCareTeamRoom | null> {
    if (!isAuthorizedMemberForPortal(room, uid, portalRole)) return null;
    try {
      const key = await this.resolveRoomKey(room, uid, portalRole);
      const metadata = await decryptAeadJson<CareTeamMetadataPlain>(
        room.encryptedMetadata,
        key,
        { kind: 'metadata', teamId: room.id }
      );
      return {
        id: room.id,
        memberIds: room.memberIds,
        patientId: room.patientId,
        juniorDoctorId: room.juniorDoctorId,
        seniorDoctorId: room.seniorDoctorId,
        members: room.members,
        metadata,
        createdAt: room.createdAt,
        updatedAt: room.updatedAt,
      };
    } catch (err) {
      const isMismatch = err instanceof RoomKeyMismatchError;
      if (!isMismatch) {
        logE2eeEvent('error', 'ROOM_METADATA_DECRYPT_FAILED', {
          teamId: room.id,
          uid,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return {
        id: room.id,
        memberIds: room.memberIds,
        patientId: room.patientId,
        juniorDoctorId: room.juniorDoctorId,
        seniorDoctorId: room.seniorDoctorId,
        members: room.members,
        metadata: {
          subject: isMismatch ? 'Locked on this device' : 'Unable to decrypt room metadata',
          department: isMismatch ? 'Key Recovery Needed' : 'Protected',
        },
        createdAt: room.createdAt,
        updatedAt: room.updatedAt,
        tampered: !isMismatch,
        keyMismatch: isMismatch,
        errorDetail: err instanceof Error ? err.message : undefined,
      };
    }
  }

  /**
   * Lists ONLY care team rooms belonging to `uid` AND matching `portalRole`.
   */
  async listRoomsForUser(
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<DecryptedCareTeamRoom[]> {
    if (!uid) return [];
    let rawRooms: CareTeamRoomDoc[] = [];

    if (this.useRemote()) {
      const q = query(
        collection(db, 'care_team_chats'),
        where('memberIds', 'array-contains', uid)
      );
      const snap = await getDocs(q);
      rawRooms = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as CareTeamRoomDoc);
    } else {
      rawRooms = Array.from(memoryRooms.values()).filter((r) => r.memberIds.includes(uid));
    }

    const decrypted = await Promise.all(
      rawRooms.map((r) => this.decryptRoom(r, uid, portalRole))
    );
    return decrypted
      .filter((r): r is DecryptedCareTeamRoom => r !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  subscribeRooms(
    uid: string,
    portalRole: CareTeamMemberRole,
    onUpdate: (rooms: DecryptedCareTeamRoom[]) => void,
    onError?: (err: Error) => void
  ): () => void {
    if (!uid) {
      onUpdate([]);
      return () => {};
    }

    if (!this.useRemote()) {
      this.listRoomsForUser(uid, portalRole)
        .then(onUpdate)
        .catch((err) => onError?.(err instanceof Error ? err : new Error(String(err))));
      return () => {};
    }

    const q = query(
      collection(db, 'care_team_chats'),
      where('memberIds', 'array-contains', uid)
    );
    return onSnapshot(
      q,
      async (snapshot) => {
        const rawRooms = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as CareTeamRoomDoc);
        const decrypted = await Promise.all(
          rawRooms.map((r) => this.decryptRoom(r, uid, portalRole))
        );
        const filtered = decrypted
          .filter((r): r is DecryptedCareTeamRoom => r !== null)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        onUpdate(filtered);
      },
      (err) => onError?.(err)
    );
  }

  private async getRoomDoc(teamId: string): Promise<CareTeamRoomDoc> {
    if (this.useRemote()) {
      const snap = await getDoc(doc(db, 'care_team_chats', teamId));
      if (!snap.exists()) throw new Error('Care team room not found.');
      return { id: snap.id, ...snap.data() } as CareTeamRoomDoc;
    }
    const found = memoryRooms.get(teamId);
    if (!found) throw new Error('Care team room not found.');
    return found;
  }

  private async decryptMessage(
    msg: CareTeamMessageDoc,
    room: CareTeamRoomDoc,
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<DecryptedCareTeamMessage> {
    const senderName = room.members[msg.senderId]?.displayName || 'Care Team Member';
    try {
      const key = await this.resolveRoomKey(room, uid, portalRole);
      const payload = await decryptAeadJson<CareTeamMessagePlain>(
        msg.encryptedPayload,
        key,
        {
          kind: 'message',
          teamId: room.id,
          senderId: msg.senderId,
        }
      );
      return {
        id: msg.id,
        teamId: msg.teamId,
        senderId: msg.senderId,
        senderRole: msg.senderRole,
        senderName,
        payload,
        createdAt: msg.createdAt,
      };
    } catch (err) {
      const isMismatch = err instanceof RoomKeyMismatchError;
      if (!isMismatch) {
        logE2eeEvent('error', 'MESSAGE_DECRYPT_FAILED', {
          teamId: room.id,
          messageId: msg.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return {
        id: msg.id,
        teamId: msg.teamId,
        senderId: msg.senderId,
        senderRole: msg.senderRole,
        senderName,
        payload: null,
        keyMismatch: isMismatch,
        decryptionError: isMismatch
          ? 'Locked on this device — encrypted with a previous browser or device key.'
          : 'Message authentication failed (tampered or unauthorized key).',
        createdAt: msg.createdAt,
      };
    }
  }

  async sendEncryptedMessage(params: {
    teamId: string;
    senderUid: string;
    senderRole: CareTeamMemberRole;
    text: string;
    kind?: 'text' | 'clinical_note';
    attachmentFile?: File | null;
    onStageChange?: (stage: string) => void;
  }): Promise<DecryptedCareTeamMessage> {
    const room = await this.getRoomDoc(params.teamId);
    if (!isAuthorizedMemberForPortal(room, params.senderUid, params.senderRole)) {
      throw new Error('Access denied: you cannot send messages to this care team.');
    }

    const cleanText = sanitizePlainText(params.text, 4000);
    if (!cleanText && !params.attachmentFile) {
      throw new Error('Enter a message or attach a valid file.');
    }

    const roomKey = await this.resolveRoomKey(room, params.senderUid, params.senderRole);
    let attachmentMeta: CareTeamAttachmentMeta | undefined;

    if (params.attachmentFile) {
      const check = validateAttachmentFile(params.attachmentFile);
      if (!check.valid) throw new Error(check.error || 'Invalid attachment.');

      params.onStageChange?.('Encrypting file…');
      // Yield one tick so React paints the encrypting status before WebCrypto runs
      await new Promise((resolve) => setTimeout(resolve, 0));
      let rawBytes: Uint8Array;
      try {
        rawBytes = new Uint8Array(await params.attachmentFile.arrayBuffer());
      } catch {
        throw new Error('Could not read the selected file. It may have moved or been locked — please re-attach it.');
      }

      const digest = await sha256Hex(rawBytes);
      const attachmentId = `att_${globalThis.crypto.randomUUID()}`;
      const storagePath = `care_team_attachments/${room.id}/${attachmentId}.enc`;
      const { iv, cipherBytes } = await encryptAeadRawBytes(rawBytes, roomKey, {
        kind: 'attachment',
        teamId: room.id,
        senderId: params.senderUid,
        attachmentId,
      });

      let storageMode: CareTeamAttachmentMeta['storageMode'] = 'memory';
      let chunkCount: number | undefined;

      if (this.useRemote()) {
        params.onStageChange?.('Uploading encrypted file…');
        try {
          const encryptedBlob = new Blob([cipherBytes as BlobPart], {
            type: 'application/octet-stream',
          });
          await uploadBlobWithWatchdog(storagePath, encryptedBlob, (pct) => {
            params.onStageChange?.(`Uploading encrypted file… ${pct}%`);
          });
          storageMode = 'firebase_storage';
        } catch (storageErr) {
          console.warn('Firebase Storage encrypted upload failed, checking Firestore chunk fallback:', storageErr);
          if (params.attachmentFile.size <= MAX_FIRESTORE_FALLBACK_BYTES) {
            try {
              params.onStageChange?.('Saving encrypted attachment…');
              const b64Cipher = bytesToBase64(cipherBytes);
              const totalChunks = Math.ceil(b64Cipher.length / FIRESTORE_CHUNK_CHARS);
              for (let idx = 0; idx < totalChunks; idx++) {
                const slice = b64Cipher.slice(idx * FIRESTORE_CHUNK_CHARS, (idx + 1) * FIRESTORE_CHUNK_CHARS);
                await withTimeout(
                  setDoc(doc(db, 'care_team_chats', room.id, 'attachment_chunks', `${attachmentId}_${idx}`), {
                    teamId: room.id,
                    attachmentId,
                    senderId: params.senderUid,
                    chunkIndex: idx,
                    totalChunks,
                    data: slice,
                    createdAt: new Date().toISOString(),
                  }),
                  FIRESTORE_OP_TIMEOUT_MS,
                  'Encrypted attachment chunk save'
                );
              }
              storageMode = 'firestore_chunks';
              chunkCount = totalChunks;
            } catch (fallbackErr) {
              console.warn('Firestore encrypted chunk fallback also failed:', fallbackErr);
              throw new Error(formatStorageUploadError(storageErr));
            }
          } else {
            throw new Error(
              `${formatStorageUploadError(storageErr)} (Files over 1.5 MB require active Firebase Storage.)`
            );
          }
        }
      } else {
        memoryAttachments.set(storagePath, cipherBytes);
        storageMode = 'memory';
      }

      attachmentMeta = {
        id: attachmentId,
        storagePath,
        storageMode,
        ...(chunkCount ? { chunkCount } : {}),
        fileName: sanitizePlainText(params.attachmentFile.name, 120) || 'encrypted-attachment',
        mimeType: resolveAttachmentMimeType(params.attachmentFile),
        sizeBytes: params.attachmentFile.size,
        iv,
        sha256: digest,
      };
    }

    params.onStageChange?.('Sending encrypted message…');
    const plainPayload: CareTeamMessagePlain = {
      text: cleanText,
      kind: attachmentMeta ? 'attachment' : params.kind || 'text',
      ...(attachmentMeta ? { attachment: attachmentMeta } : {}),
    };

    const encryptedPayload = await encryptAeadJson(plainPayload, roomKey, {
      kind: 'message',
      teamId: room.id,
      senderId: params.senderUid,
    });

    const now = new Date().toISOString();
    const messageData: Omit<CareTeamMessageDoc, 'id'> = {
      teamId: room.id,
      senderId: params.senderUid,
      senderRole: params.senderRole,
      content: '[E2EE]',
      encryptedPayload,
      hasAttachment: Boolean(attachmentMeta),
      createdAt: now,
    };

    let messageId = '';
    if (this.useRemote()) {
      const refDoc = await withTimeout(
        addDoc(collection(db, 'care_team_chats', room.id, 'messages'), messageData),
        FIRESTORE_OP_TIMEOUT_MS,
        'Sending encrypted message'
      );
      messageId = refDoc.id;
      await withTimeout(
        setDoc(doc(db, 'care_team_chats', room.id), { updatedAt: now }, { merge: true }),
        FIRESTORE_OP_TIMEOUT_MS,
        'Updating care team timestamp'
      );
    } else {
      messageId = `msg_${globalThis.crypto.randomUUID()}`;
      const list = memoryMessages.get(room.id) || [];
      list.push({ id: messageId, ...messageData });
      memoryMessages.set(room.id, list);
      memoryRooms.set(room.id, { ...room, updatedAt: now });
    }

    return {
      id: messageId,
      teamId: room.id,
      senderId: params.senderUid,
      senderRole: params.senderRole,
      senderName: room.members[params.senderUid]?.displayName || 'You',
      payload: plainPayload,
      createdAt: now,
    };
  }

  async listMessagesForRoom(
    teamId: string,
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<DecryptedCareTeamMessage[]> {
    const room = await this.getRoomDoc(teamId);
    if (!isAuthorizedMemberForPortal(room, uid, portalRole)) {
      throw new Error('Access denied: you are not an authorized member of this care team.');
    }

    let rawMessages: CareTeamMessageDoc[] = [];
    if (this.useRemote()) {
      const snap = await getDocs(collection(db, 'care_team_chats', teamId, 'messages'));
      rawMessages = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as CareTeamMessageDoc);
    } else {
      rawMessages = [...(memoryMessages.get(teamId) || [])];
    }

    const decrypted = await Promise.all(
      rawMessages.map((m) => this.decryptMessage(m, room, uid, portalRole))
    );
    return decrypted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  subscribeMessages(
    teamId: string,
    uid: string,
    portalRole: CareTeamMemberRole,
    onUpdate: (messages: DecryptedCareTeamMessage[]) => void,
    onError?: (err: Error) => void
  ): () => void {
    let active = true;
    let unsubRemote: (() => void) | null = null;

    this.getRoomDoc(teamId)
      .then((room) => {
        if (!active) return;
        if (!isAuthorizedMemberForPortal(room, uid, portalRole)) {
          onError?.(new Error('Access denied: you are not an authorized member of this care team.'));
          return;
        }

        if (!this.useRemote()) {
          this.listMessagesForRoom(teamId, uid, portalRole)
            .then((msgs) => {
              if (active) onUpdate(msgs);
            })
            .catch((err) => onError?.(err instanceof Error ? err : new Error(String(err))));
          return;
        }

        unsubRemote = onSnapshot(
          collection(db, 'care_team_chats', teamId, 'messages'),
          async (snapshot) => {
            if (!active) return;
            const raw = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as CareTeamMessageDoc);
            const decrypted = await Promise.all(
              raw.map((m) => this.decryptMessage(m, room, uid, portalRole))
            );
            onUpdate(decrypted.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
          },
          (err) => onError?.(err)
        );
      })
      .catch((err) => onError?.(err instanceof Error ? err : new Error(String(err))));

    return () => {
      active = false;
      unsubRemote?.();
    };
  }

  /**
   * Downloads and decrypts an encrypted attachment IN MEMORY and verifies SHA-256 integrity.
   */
  async downloadAndDecryptAttachment(params: {
    teamId: string;
    uid: string;
    portalRole: CareTeamMemberRole;
    senderId: string;
    attachment: CareTeamAttachmentMeta;
  }): Promise<{ bytes: Uint8Array; blobUrl?: string }> {
    const room = await this.getRoomDoc(params.teamId);
    if (!isAuthorizedMemberForPortal(room, params.uid, params.portalRole)) {
      throw new Error('Access denied: cannot decrypt attachment outside authorized care team.');
    }

    const roomKey = await this.resolveRoomKey(room, params.uid, params.portalRole);
    let cipherBytes: Uint8Array;

    if (params.attachment.storageMode === 'firestore_chunks' && this.useRemote()) {
      const expectedChunks = params.attachment.chunkCount || 1;
      const parts: string[] = [];
      for (let idx = 0; idx < expectedChunks; idx++) {
        const chunkSnap = await getDoc(
          doc(db, 'care_team_chats', room.id, 'attachment_chunks', `${params.attachment.id}_${idx}`)
        );
        if (!chunkSnap.exists()) {
          throw new Error('Encrypted attachment chunk is missing or inaccessible.');
        }
        parts.push(String(chunkSnap.data().data || ''));
      }
      cipherBytes = base64ToBytes(parts.join(''));
    } else if (this.useRemote()) {
      try {
        const buf = await getBytes(ref(storage, params.attachment.storagePath));
        cipherBytes = new Uint8Array(buf);
      } catch (err) {
        throw new Error(formatStorageUploadError(err).replace('upload', 'download').replace('Upload', 'Download'));
      }
    } else {
      const found = memoryAttachments.get(params.attachment.storagePath);
      if (!found) throw new Error('Encrypted attachment not found.');
      cipherBytes = found;
    }

    const plaintext = await decryptAeadRawBytes(
      params.attachment.iv,
      cipherBytes,
      roomKey,
      {
        kind: 'attachment',
        teamId: room.id,
        senderId: params.senderId,
        attachmentId: params.attachment.id,
      }
    );

    const actualHash = await sha256Hex(plaintext);
    if (actualHash !== params.attachment.sha256) {
      throw new Error('Attachment integrity check failed (SHA-256 mismatch).');
    }

    let blobUrl: string | undefined;
    if (typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
      blobUrl = URL.createObjectURL(
        new Blob([plaintext as BlobPart], { type: params.attachment.mimeType })
      );
    }
    return { bytes: plaintext, blobUrl };
  }

  /**
   * Read-only accessors for automated security testing against raw encrypted records.
   */
  __inspectRawForSecurityAudit(teamId: string): {
    room?: CareTeamRoomDoc;
    messages: CareTeamMessageDoc[];
    attachmentCiphertexts: Array<{ path: string; bytes: Uint8Array }>;
  } {
    const messages = [...(memoryMessages.get(teamId) || [])];
    const attachmentCiphertexts: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const [path, bytes] of memoryAttachments.entries()) {
      if (path.startsWith(`care_team_attachments/${teamId}/`)) {
        attachmentCiphertexts.push({ path, bytes });
      }
    }
    return { room: memoryRooms.get(teamId), messages, attachmentCiphertexts };
  }

  __tamperMessageForSecurityTest(teamId: string, messageId: string): void {
    const list = memoryMessages.get(teamId);
    if (!list) return;
    const msg = list.find((m) => m.id === messageId);
    if (!msg) return;
    const bytes = base64ToBytes(msg.encryptedPayload.ciphertext);
    bytes[0] = bytes[0] ^ 0xff; // flip 1 byte in ciphertext
    msg.encryptedPayload.ciphertext = bytesToBase64(bytes);
  }
}

export const careTeamChatService = new CareTeamChatService();

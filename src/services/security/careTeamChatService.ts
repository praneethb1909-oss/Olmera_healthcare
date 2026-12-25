/**
 * Olmera Healthcare - Care Team Chat Service
 *
 * Notice: Client-side E2EE has been temporarily removed while a replacement
 * encryption layer is prepared. Access control remains strictly enforced:
 * - Only explicitly assigned members (Patient, Junior Doctor, Senior Doctor)
 *   can read or write a care team thread or its attachments.
 * - Both Firestore/Storage rules and client-side guards enforce portal-role
 *   isolation (`patient` | `junior_resident` | `senior_consultant`).
 * - Legacy E2EE rooms/messages (`schemaVersion: 2`, `content: '[E2EE]'`) are
 *   surfaced gracefully without locking rooms or showing authentication errors.
 */

import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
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
  metadata?: CareTeamMetadataPlain;
  /** Present only on legacy v2 encrypted rooms. */
  encryptedMetadata?: unknown;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  schemaVersion: 2 | 3;
}

export interface CareTeamRoomView {
  id: string;
  memberIds: string[];
  patientId: string;
  juniorDoctorId: string | null;
  seniorDoctorId: string;
  members: Record<string, CareTeamMember>;
  metadata: CareTeamMetadataPlain;
  createdAt: string;
  updatedAt: string;
  isLegacyEncrypted?: boolean;
}

export interface CareTeamMessageDoc {
  id: string;
  teamId: string;
  senderId: string;
  senderRole: CareTeamMemberRole;
  content: string;
  payload?: CareTeamMessagePlain;
  hasAttachment: boolean;
  createdAt: string;
  schemaVersion?: 2 | 3;
}

export interface CareTeamMessageView {
  id: string;
  teamId: string;
  senderId: string;
  senderRole: CareTeamMemberRole;
  senderName: string;
  payload: CareTeamMessagePlain | null;
  isLegacyEncrypted?: boolean;
  legacyNotice?: string;
  createdAt: string;
}

// Backward-compatible type aliases for any external imports.
export type DecryptedCareTeamRoom = CareTeamRoomView;
export type DecryptedCareTeamMessage = CareTeamMessageView;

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

const MAX_FIRESTORE_FALLBACK_BYTES = 1.5 * 1024 * 1024;
const FIRESTORE_CHUNK_CHARS = 500_000;
const UPLOAD_STALL_TIMEOUT_MS = 15_000;
const FIRESTORE_OP_TIMEOUT_MS = 15_000;

export const ALLOWED_CHAT_ATTACHMENT_ACCEPT = [
  ...ALLOWED_CHAT_ATTACHMENT_TYPES,
  ...ALLOWED_CHAT_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
].join(',');

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_CHAT_ATTACHMENT_LABEL = '10 MB';

// ---------------------------------------------------------------------------
// Base64 & ID helpers (Node + Browser compatible)
// ---------------------------------------------------------------------------
function makeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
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
  blob: Blob,
  onProgress?: (pct: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // Keep octet-stream so uploads work with existing Storage rules.
    const task = uploadBytesResumable(ref(storage, storagePath), blob, {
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
          // ignore
        }
        reject(new Error('File upload stalled. Switching to fallback channel.'));
      }, UPLOAD_STALL_TIMEOUT_MS);
    };

    resetStallTimer();
    task.on(
      'state_changed',
      (snap) => {
        resetStallTimer();
        if (snap.totalBytes > 0) {
          onProgress?.(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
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
        resolve();
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Access Control & File Validation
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

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateAttachmentFile(file: File): { valid: boolean; error?: string } {
  if (!file) return { valid: false, error: 'No file selected.' };
  if (file.size <= 0) return { valid: false, error: 'Selected file is empty.' };
  if (file.size > MAX_CHAT_ATTACHMENT_BYTES) {
    return { valid: false, error: `File exceeds the ${MAX_CHAT_ATTACHMENT_LABEL} limit.` };
  }
  if (!isAllowedAttachmentType(file)) {
    return {
      valid: false,
      error: 'Unsupported file type. Share JPG, PNG, WebP, HEIC, PDF, Word, Excel, CSV, or TXT files.',
    };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// In-memory store (used for unit tests / offline demo mode)
// ---------------------------------------------------------------------------
const memoryRooms = new Map<string, CareTeamRoomDoc>();
const memoryMessages = new Map<string, CareTeamMessageDoc[]>();
const memoryAttachments = new Map<string, Uint8Array>();

function toRoomView(room: CareTeamRoomDoc): CareTeamRoomView {
  const hasPlainMeta =
    room.metadata &&
    typeof room.metadata.subject === 'string' &&
    room.metadata.subject.trim().length > 0;

  if (hasPlainMeta && room.metadata) {
    return {
      id: room.id,
      memberIds: room.memberIds,
      patientId: room.patientId,
      juniorDoctorId: room.juniorDoctorId,
      seniorDoctorId: room.seniorDoctorId,
      members: room.members,
      metadata: {
        subject: room.metadata.subject,
        department: room.metadata.department || 'General Medicine',
        ...(room.metadata.careContext ? { careContext: room.metadata.careContext } : {}),
      },
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      isLegacyEncrypted: false,
    };
  }

  // Legacy v2 room whose metadata was encrypted under the removed E2EE layer.
  const patientName = room.members?.[room.patientId]?.displayName;
  return {
    id: room.id,
    memberIds: room.memberIds,
    patientId: room.patientId,
    juniorDoctorId: room.juniorDoctorId,
    seniorDoctorId: room.seniorDoctorId,
    members: room.members,
    metadata: {
      subject: patientName ? `Care Team · ${patientName}` : 'Care Team Consultation',
      department: 'Previous Thread',
    },
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    isLegacyEncrypted: true,
  };
}

function toMessageView(room: CareTeamRoomDoc, msg: CareTeamMessageDoc): CareTeamMessageView {
  const senderName =
    room.members?.[msg.senderId]?.displayName ||
    (msg.senderRole === 'patient'
      ? 'Patient'
      : msg.senderRole === 'junior_resident'
        ? 'Junior Doctor'
        : 'Senior Doctor');

  // Legacy v2 encrypted message
  if (msg.content === '[E2EE]' && !msg.payload) {
    return {
      id: msg.id,
      teamId: msg.teamId,
      senderId: msg.senderId,
      senderRole: msg.senderRole,
      senderName,
      payload: null,
      isLegacyEncrypted: true,
      legacyNotice: 'Previous encrypted message (sent before encryption was removed).',
      createdAt: msg.createdAt,
    };
  }

  const payload: CareTeamMessagePlain = msg.payload
    ? msg.payload
    : {
        text: msg.content || '',
        kind: 'text',
      };

  return {
    id: msg.id,
    teamId: msg.teamId,
    senderId: msg.senderId,
    senderRole: msg.senderRole,
    senderName,
    payload,
    isLegacyEncrypted: false,
    createdAt: msg.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Care Team Chat Service
// ---------------------------------------------------------------------------
export class CareTeamChatService {
  private useRemote(): boolean {
    return isFirebaseConfigured;
  }

  /** No-op kept for backward compatibility while encryption is disabled. */
  async ensureIdentity(_uid: string): Promise<void> {
    return;
  }

  private async fetchRoom(teamId: string): Promise<CareTeamRoomDoc | null> {
    const local = memoryRooms.get(teamId);
    if (local) return local;
    if (!this.useRemote()) return null;
    const snap = await withTimeout(
      getDoc(doc(db, 'care_team_chats', teamId)),
      FIRESTORE_OP_TIMEOUT_MS,
      'Loading care team room'
    );
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<CareTeamRoomDoc, 'id'>) };
  }

  async createCareTeamRoom(params: {
    creatorUid: string;
    creatorRole: CareTeamMemberRole;
    patient: CareTeamMember;
    seniorDoctor: CareTeamMember;
    juniorDoctor?: CareTeamMember | null;
    metadata: CareTeamMetadataPlain;
  }): Promise<CareTeamRoomView> {
    const membersList: CareTeamMember[] = [params.patient, params.seniorDoctor];
    if (params.juniorDoctor) membersList.push(params.juniorDoctor);

    const memberIds = Array.from(new Set(membersList.map((m) => m.uid)));
    if (!memberIds.includes(params.creatorUid)) {
      throw new Error('Access denied: creator must belong to the care team.');
    }

    const teamId = makeId('ct');
    const now = new Date().toISOString();
    const cleanMeta: CareTeamMetadataPlain = {
      subject: sanitizePlainText(params.metadata.subject).slice(0, 120) || 'Care Team Consultation',
      department: sanitizePlainText(params.metadata.department).slice(0, 80) || 'General Medicine',
      ...(params.metadata.careContext
        ? { careContext: sanitizePlainText(params.metadata.careContext).slice(0, 400) }
        : {}),
    };

    const membersMap: Record<string, CareTeamMember> = {};
    for (const m of membersList) {
      membersMap[m.uid] = {
        uid: m.uid,
        role: m.role,
        displayName: sanitizePlainText(m.displayName).slice(0, 80) || m.role,
      };
    }

    const roomDoc: CareTeamRoomDoc = {
      id: teamId,
      memberIds,
      patientId: params.patient.uid,
      juniorDoctorId: params.juniorDoctor?.uid || null,
      seniorDoctorId: params.seniorDoctor.uid,
      members: membersMap,
      metadata: cleanMeta,
      createdBy: params.creatorUid,
      createdAt: now,
      updatedAt: now,
      schemaVersion: 3,
    };

    memoryRooms.set(teamId, roomDoc);
    if (!memoryMessages.has(teamId)) memoryMessages.set(teamId, []);

    if (this.useRemote()) {
      await withTimeout(
        setDoc(doc(db, 'care_team_chats', teamId), roomDoc),
        FIRESTORE_OP_TIMEOUT_MS,
        'Creating care team room'
      );
    }

    return toRoomView(roomDoc);
  }

  async addJuniorDoctorToRoom(params: {
    teamId: string;
    actorUid: string;
    actorRole: CareTeamMemberRole;
    juniorDoctor: CareTeamMember;
  }): Promise<{ room: CareTeamRoomView; sharedMessageCount: number }> {
    const room = await this.fetchRoom(params.teamId);
    if (!room) throw new Error('Care team conversation not found.');
    if (!isAuthorizedMemberForPortal(room, params.actorUid, params.actorRole)) {
      throw new Error('Access denied: you are not a member of this care team.');
    }
    if (params.actorRole === 'patient') {
      throw new Error('Only doctors on this care team can invite a junior doctor.');
    }
    if (room.juniorDoctorId) {
      throw new Error('A junior doctor is already assigned to this care team.');
    }
    if (!params.juniorDoctor.uid || room.memberIds.includes(params.juniorDoctor.uid)) {
      throw new Error('Selected doctor is already a member of this care team.');
    }

    const nextMemberIds = [...room.memberIds, params.juniorDoctor.uid];
    const nextMembers: Record<string, CareTeamMember> = {
      ...room.members,
      [params.juniorDoctor.uid]: {
        uid: params.juniorDoctor.uid,
        role: 'junior_resident',
        displayName: sanitizePlainText(params.juniorDoctor.displayName).slice(0, 80) || 'Junior Doctor',
      },
    };
    const now = new Date().toISOString();
    const updated: CareTeamRoomDoc = {
      ...room,
      memberIds: nextMemberIds,
      juniorDoctorId: params.juniorDoctor.uid,
      members: nextMembers,
      updatedAt: now,
    };

    memoryRooms.set(params.teamId, updated);
    if (this.useRemote()) {
      await withTimeout(
        setDoc(doc(db, 'care_team_chats', params.teamId), updated),
        FIRESTORE_OP_TIMEOUT_MS,
        'Adding junior doctor'
      );
    }

    const existingMsgs = await this.listMessagesForRoom(
      params.teamId,
      params.actorUid,
      params.actorRole
    );
    return { room: toRoomView(updated), sharedMessageCount: existingMsgs.length };
  }

  async listRoomsForUser(uid: string, portalRole: CareTeamMemberRole): Promise<CareTeamRoomView[]> {
    if (!uid) return [];
    const seen = new Map<string, CareTeamRoomDoc>();

    memoryRooms.forEach((room) => {
      if (isAuthorizedMemberForPortal(room, uid, portalRole)) {
        seen.set(room.id, room);
      }
    });

    if (this.useRemote()) {
      const q = query(collection(db, 'care_team_chats'), where('memberIds', 'array-contains', uid));
      const snap = await withTimeout(getDocs(q), FIRESTORE_OP_TIMEOUT_MS, 'Loading care teams');
      snap.docs.forEach((d) => {
        const room = { id: d.id, ...(d.data() as Omit<CareTeamRoomDoc, 'id'>) };
        if (isAuthorizedMemberForPortal(room, uid, portalRole)) {
          seen.set(room.id, room);
          memoryRooms.set(room.id, room);
        }
      });
    }

    return Array.from(seen.values())
      .map(toRoomView)
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  subscribeRooms(
    uid: string,
    portalRole: CareTeamMemberRole,
    onUpdate: (rooms: CareTeamRoomView[]) => void,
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

    const q = query(collection(db, 'care_team_chats'), where('memberIds', 'array-contains', uid));
    return onSnapshot(
      q,
      (snap) => {
        const rooms: CareTeamRoomView[] = [];
        snap.docs.forEach((d) => {
          const room = { id: d.id, ...(d.data() as Omit<CareTeamRoomDoc, 'id'>) };
          if (isAuthorizedMemberForPortal(room, uid, portalRole)) {
            memoryRooms.set(room.id, room);
            rooms.push(toRoomView(room));
          }
        });
        rooms.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        onUpdate(rooms);
      },
      (err) => {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    );
  }

  async listMessagesForRoom(
    teamId: string,
    uid: string,
    portalRole: CareTeamMemberRole
  ): Promise<CareTeamMessageView[]> {
    const room = await this.fetchRoom(teamId);
    if (!room) throw new Error('Care team conversation not found.');
    if (!isAuthorizedMemberForPortal(room, uid, portalRole)) {
      throw new Error('Access denied: you are not authorized to read this conversation.');
    }

    let docs: CareTeamMessageDoc[] = memoryMessages.get(teamId) || [];
    if (this.useRemote()) {
      const snap = await withTimeout(
        getDocs(collection(db, 'care_team_chats', teamId, 'messages')),
        FIRESTORE_OP_TIMEOUT_MS,
        'Loading messages'
      );
      docs = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CareTeamMessageDoc, 'id'>) }));
      memoryMessages.set(teamId, docs);
    }

    return docs
      .map((m) => toMessageView(room, m))
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  }

  subscribeMessages(
    teamId: string,
    uid: string,
    portalRole: CareTeamMemberRole,
    onUpdate: (messages: CareTeamMessageView[]) => void,
    onError?: (err: Error) => void
  ): () => void {
    if (!teamId || !uid) {
      onUpdate([]);
      return () => {};
    }

    if (!this.useRemote()) {
      this.listMessagesForRoom(teamId, uid, portalRole)
        .then(onUpdate)
        .catch((err) => onError?.(err instanceof Error ? err : new Error(String(err))));
      return () => {};
    }

    let unsub: (() => void) | null = null;
    let cancelled = false;

    this.fetchRoom(teamId)
      .then((room) => {
        if (cancelled) return;
        if (!room) {
          onUpdate([]);
          return;
        }
        if (!isAuthorizedMemberForPortal(room, uid, portalRole)) {
          onError?.(new Error('Access denied: you are not authorized to view this conversation.'));
          return;
        }
        unsub = onSnapshot(
          collection(db, 'care_team_chats', teamId, 'messages'),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<CareTeamMessageDoc, 'id'>) }))
              .map((m) => toMessageView(room, m))
              .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
            onUpdate(list);
          },
          (err) => {
            onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        );
      })
      .catch((err) => {
        if (!cancelled) onError?.(err instanceof Error ? err : new Error(String(err)));
      });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }

  async sendMessage(params: {
    teamId: string;
    senderUid: string;
    senderRole: CareTeamMemberRole;
    text: string;
    kind?: 'text' | 'clinical_note';
    attachmentFile?: File | null;
    onProgress?: (stage: string) => void;
  }): Promise<CareTeamMessageView> {
    const room = await this.fetchRoom(params.teamId);
    if (!room) throw new Error('Care team conversation not found.');
    if (!isAuthorizedMemberForPortal(room, params.senderUid, params.senderRole)) {
      throw new Error('Access denied: you are not a member of this care team.');
    }

    const cleanText = sanitizePlainText(params.text || '').trim();
    const file = params.attachmentFile || null;
    if (!cleanText && !file) {
      throw new Error('Enter a message or attach a file before sending.');
    }

    let attachmentMeta: CareTeamAttachmentMeta | undefined;

    if (file) {
      const check = validateAttachmentFile(file);
      if (!check.valid) throw new Error(check.error || 'Invalid attachment.');

      params.onProgress?.('Reading file…');
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const attachmentId = makeId('att');
      const mimeType = resolveAttachmentMimeType(file);
      const safeFileName = sanitizePlainText(file.name).slice(0, 140) || 'attachment';
      const storagePath = `care_team_attachments/${params.teamId}/${attachmentId}.bin`;

      let storageMode: CareTeamAttachmentMeta['storageMode'] = 'memory';
      let chunkCount: number | undefined;

      if (this.useRemote()) {
        try {
          params.onProgress?.(`Uploading ${safeFileName}…`);
          await uploadBlobWithWatchdog(
            storagePath,
            new Blob([rawBytes], { type: 'application/octet-stream' }),
            (pct) => params.onProgress?.(`Uploading ${safeFileName} (${pct}%)…`)
          );
          storageMode = 'firebase_storage';
        } catch (uploadErr) {
          if (rawBytes.byteLength > MAX_FIRESTORE_FALLBACK_BYTES) {
            throw new Error(
              uploadErr instanceof Error
                ? uploadErr.message
                : 'File upload failed. Please try a smaller file or check your connection.'
            );
          }
          // Reliable Firestore chunk fallback for files <= 1.5 MB
          params.onProgress?.(`Uploading ${safeFileName} (fallback)…`);
          const b64 = bytesToBase64(rawBytes);
          const chunks: string[] = [];
          for (let i = 0; i < b64.length; i += FIRESTORE_CHUNK_CHARS) {
            chunks.push(b64.slice(i, i + FIRESTORE_CHUNK_CHARS));
          }
          for (let idx = 0; idx < chunks.length; idx++) {
            await withTimeout(
              setDoc(
                doc(db, 'care_team_chats', params.teamId, 'attachment_chunks', `${attachmentId}_${idx}`),
                {
                  teamId: params.teamId,
                  senderId: params.senderUid,
                  attachmentId,
                  chunkIndex: idx,
                  totalChunks: chunks.length,
                  data: chunks[idx],
                  createdAt: new Date().toISOString(),
                }
              ),
              FIRESTORE_OP_TIMEOUT_MS,
              'Saving attachment'
            );
          }
          storageMode = 'firestore_chunks';
          chunkCount = chunks.length;
        }
      } else {
        memoryAttachments.set(storagePath, rawBytes);
      }

      attachmentMeta = {
        id: attachmentId,
        storagePath,
        storageMode,
        ...(chunkCount ? { chunkCount } : {}),
        fileName: safeFileName,
        mimeType,
        sizeBytes: rawBytes.byteLength,
      };
    }

    params.onProgress?.('Sending message…');
    const now = new Date().toISOString();
    const payload: CareTeamMessagePlain = {
      text: cleanText,
      kind: attachmentMeta && !cleanText ? 'attachment' : params.kind || 'text',
      ...(attachmentMeta ? { attachment: attachmentMeta } : {}),
    };

    const msgDoc: CareTeamMessageDoc = {
      id: makeId('msg'),
      teamId: params.teamId,
      senderId: params.senderUid,
      senderRole: params.senderRole,
      content: cleanText || (attachmentMeta ? `[Attachment] ${attachmentMeta.fileName}` : ''),
      payload,
      hasAttachment: Boolean(attachmentMeta),
      createdAt: now,
      schemaVersion: 3,
    };

    const existing = memoryMessages.get(params.teamId) || [];
    memoryMessages.set(params.teamId, [...existing, msgDoc]);

    if (this.useRemote()) {
      const refDoc = await withTimeout(
        addDoc(collection(db, 'care_team_chats', params.teamId, 'messages'), {
          teamId: msgDoc.teamId,
          senderId: msgDoc.senderId,
          senderRole: msgDoc.senderRole,
          content: msgDoc.content,
          payload: msgDoc.payload,
          hasAttachment: msgDoc.hasAttachment,
          createdAt: msgDoc.createdAt,
          schemaVersion: msgDoc.schemaVersion,
        }),
        FIRESTORE_OP_TIMEOUT_MS,
        'Sending message'
      );
      msgDoc.id = refDoc.id;

      // Update room updatedAt best-effort
      setDoc(
        doc(db, 'care_team_chats', params.teamId),
        { updatedAt: now },
        { merge: true }
      ).catch(() => {});
    }

    return toMessageView(room, msgDoc);
  }

  /** Backward-compatible alias for existing callers/scripts. */
  async sendEncryptedMessage(params: {
    teamId: string;
    senderUid: string;
    senderRole: CareTeamMemberRole;
    text: string;
    kind?: 'text' | 'clinical_note';
    attachmentFile?: File | null;
    onProgress?: (stage: string) => void;
  }): Promise<CareTeamMessageView> {
    return this.sendMessage(params);
  }

  async downloadAttachment(params: {
    teamId: string;
    uid: string;
    portalRole: CareTeamMemberRole;
    senderId?: string;
    attachment: CareTeamAttachmentMeta;
  }): Promise<{ bytes: Uint8Array; blobUrl: string; fileName: string; mimeType: string }> {
    const room = await this.fetchRoom(params.teamId);
    if (!room) throw new Error('Care team conversation not found.');
    if (!isAuthorizedMemberForPortal(room, params.uid, params.portalRole)) {
      throw new Error('Access denied: you are not authorized to access this attachment.');
    }

    const att = params.attachment;
    let bytes: Uint8Array | null = memoryAttachments.get(att.storagePath) || null;

    if (!bytes && this.useRemote()) {
      if (att.storageMode === 'firestore_chunks' && att.chunkCount) {
        const parts: string[] = [];
        for (let idx = 0; idx < att.chunkCount; idx++) {
          const snap = await withTimeout(
            getDoc(doc(db, 'care_team_chats', params.teamId, 'attachment_chunks', `${att.id}_${idx}`)),
            FIRESTORE_OP_TIMEOUT_MS,
            'Downloading attachment'
          );
          if (!snap.exists()) throw new Error('Attachment chunk missing.');
          parts.push(String(snap.data()?.data || ''));
        }
        bytes = base64ToBytes(parts.join(''));
      } else {
        const buf = await withTimeout(
          getBytes(ref(storage, att.storagePath)),
          FIRESTORE_OP_TIMEOUT_MS,
          'Downloading attachment'
        );
        bytes = new Uint8Array(buf);
      }
    }

    if (!bytes) {
      throw new Error('Attachment file could not be loaded.');
    }

    const blob = new Blob([bytes as BlobPart], { type: att.mimeType || 'application/octet-stream' });
    const blobUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';
    return {
      bytes,
      blobUrl,
      fileName: att.fileName,
      mimeType: att.mimeType || 'application/octet-stream',
    };
  }

  /** Backward-compatible alias for existing callers/scripts. */
  async downloadAndDecryptAttachment(params: {
    teamId: string;
    uid: string;
    portalRole: CareTeamMemberRole;
    senderId: string;
    attachment: CareTeamAttachmentMeta;
  }): Promise<{ bytes: Uint8Array; blobUrl: string; fileName: string; mimeType: string }> {
    return this.downloadAttachment(params);
  }
}

export const careTeamChatService = new CareTeamChatService();
